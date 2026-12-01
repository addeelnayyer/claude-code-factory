// The flow tests' harness: the real app on a fresh database and fresh fakes (`createHarness`), serving the built PWA on a
// free 127.0.0.1 port the way the composition root does, driven by a headless Chromium through Playwright, all in the
// test's own process, so a test scripts the same fake instances the app is wired to. See tests/flows/README.md.
import { afterEach } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, expect as playwrightExpect, type Browser, type Dialog } from "@playwright/test";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { startServer } from "../../../src/server/server.ts";
import { createScratch } from "../../support/git-repo.ts";
import { createHarness, pollUntil } from "../../support/harness.ts";

/** Playwright's web-first assertions: each retries until it holds (5s), so a test waits for a live update without sleeping. */
export const expect = playwrightExpect.configure({ timeout: 5_000 });

const webRoot = join(import.meta.dir, "../../../dist/web");

let browser: Promise<Browser> | undefined;

/**
 * The one Chromium every flow in the run gets its browser context from, launched by the first flow and never closed:
 * Playwright kills it when the test process exits. Closing it after each file broke the next file's browser at random.
 * The closed browser's DevTools pipe handles are left for Bun's garbage collector, which closes their fd numbers again
 * when it finalizes them, by then the next browser's own pipe, so Chromium sees its pipe end mid-test and every later
 * Playwright call hangs. One browser for the run means no pipe is ever closed while tests run.
 */
function sharedBrowser() {
  // Full Chromium in its new headless mode, not the headless shell, which answers "denied" to Notification.permission.
  // No host resolves but 127.0.0.1, where the app is served, so nothing leaves the machine.
  return (browser ??= chromium.launch({ channel: "chromium", args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] }));
}

export type FlowOptions = Parameters<typeof createHarness>[0];
export type Flow = Awaited<ReturnType<ReturnType<typeof useFlows>["start"]>>;

/**
 * Sets up a test file for flow tests: call it once at the top of the file, then `await flows.start()` in each test.
 * Each started flow is torn down after its test, which then fails if the browser asked for anything but the local app
 * or the page threw. Every file shares one browser (see `sharedBrowser`).
 */
export function useFlows() {
  const started: (() => Promise<void>)[] = [];

  afterEach(async () => {
    const failures: unknown[] = [];
    for (const end of started.splice(0).reverse()) await end().catch(e => failures.push(e));
    if (failures.length) throw failures[0];
  });
  return {
    /** A fresh app (same options as `createHarness`) and a fresh browser context with one page, not yet opened. */
    async start(opts: FlowOptions = {}) {
      if (!existsSync(join(webRoot, "index.html"))) throw new Error("No built web app in dist/web: run the flow tests with `bun run test:flows`.");
      const { close: closeHarness, ...app } = await createHarness(opts);
      app.app.use("/*", serveStatic({ root: webRoot }));
      app.app.get("*", serveStatic({ path: join(webRoot, "index.html") })); // client-side routes
      // In front of the app, so `holdNext` can hold a request before the app sees it.
      const holds: { path: RegExp; hold: () => Promise<void> }[] = [];
      const front = new Hono();
      front.use("*", async (c, next) => {
        const i = holds.findIndex(h => h.path.test(new URL(c.req.url).pathname));
        if (i >= 0) await holds.splice(i, 1)[0]!.hold();
        await next();
      });
      front.all("*", c => app.app.fetch(c.req.raw, c.env));
      const server = startServer(front, { port: 0 });
      const origin = `http://${server.hostname}:${server.port}`;

      const context = await (await sharedBrowser()).newContext({ baseURL: origin });
      context.setDefaultTimeout(5_000);

      // Nothing leaves the machine (see `sharedBrowser`), and asking for any other host fails the test when it ends. The
      // requests are only watched, not intercepted: intercepting them raced the context's close on Linux and broke the
      // browser connection for the tests after.
      const offHost: string[] = [];
      context.on("request", request => {
        const url = new URL(request.url());
        if (/^https?:$/.test(url.protocol) && url.origin !== origin) offHost.push(request.url());
      });
      const pageErrors: string[] = [];
      const page = await context.newPage();
      page.on("pageerror", e => pageErrors.push(e.message));

      let scratch: ReturnType<typeof createScratch> | undefined;
      const scratchFolder = () => (scratch ??= offline(createScratch()));

      let ended = false;
      const end = async () => {
        if (ended) return;
        ended = true;
        // Leave the app before closing, so the SSE stream ends while Playwright still tracks it: closing the context with
        // the stream open lets its response arrive after Playwright forgot the request, which breaks the browser connection.
        for (const open of context.pages()) await open.goto("about:blank").catch(() => {});
        await context.close();
        await server.stop(true);
        await closeHarness();
        scratch?.cleanup();
        if (offHost.length) throw new Error(`The browser asked for hosts other than the app:\n${offHost.join("\n")}`);
        if (pageErrors.length) throw new Error(`The page threw:\n${pageErrors.join("\n")}`);
      };
      started.push(end);

      return {
        ...app,
        page,
        context,
        /** Where the app is served, e.g. http://127.0.0.1:54321. */
        origin,
        /** Loads the app at a hash route, e.g. "#/backlog" or "#/work-item/101". */
        open: async (route = "#/inbox") => {
          await page.goto(`/${route}`);
          // The app registers its service worker on load, which then fetches the shell to cache it. Waiting until it's
          // active means those fetches are done, so neither the test nor its end races them.
          await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
        },
        /** Reloads the page itself (not just its hash route), waiting for the service worker as `open` does. */
        reload: async () => {
          await page.reload();
          await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
        },
        /** Chooses `option` (by its whole name) in the combobox named `combobox`, as the user would: open it, then click. */
        choose: async (combobox: string, option: string) => {
          await page.getByRole("combobox", { name: combobox }).click();
          await page.getByRole("option", { name: option, exact: true }).click();
        },
        /**
         * Answers the next Confirm, the app's `alertdialog`: presses its action unless `accept` is false, else Cancel. Call
         * before the click that raises it; resolves with its message, the question it asks then its description, once
         * it has closed. A native `window.confirm` (or alert or prompt) is answered the same way, though the app has none.
         */
        answerConfirm: ({ accept = true } = {}) =>
          new Promise<string>((resolve, reject) => {
            let answered = false;
            const native = async (dialog: Dialog) => {
              if (answered) return;
              answered = true;
              await (accept ? dialog.accept() : dialog.dismiss());
              resolve(dialog.message());
            };
            page.once("dialog", native);
            const confirm = page.getByRole("alertdialog");
            confirm.waitFor().then(
              async () => {
                if (answered) return;
                answered = true;
                page.off("dialog", native);
                const message = await confirm.evaluate(el =>
                  ["aria-labelledby", "aria-describedby"]
                    .map(attribute => document.getElementById(el.getAttribute(attribute) ?? "")?.innerText.trim())
                    .filter(Boolean)
                    .join(" "),
                );
                await (accept ? confirm.getByRole("button").filter({ hasNotText: /^Cancel$/ }) : confirm.getByRole("button", { name: "Cancel", exact: true })).click();
                await confirm.waitFor({ state: "hidden" });
                resolve(message);
              },
              () => {
                if (answered) return;
                page.off("dialog", native);
                reject(new Error("No Confirm appeared."));
              },
            );
          }),
        /**
         * Holds the next request to the app whose path matches `path` until the returned function is called, so a test sees
         * the page while it's in flight. The function fails if no request was held. The server holds it, not the browser:
         * once the app's service worker is involved, Playwright doesn't reliably see the page's requests to route them.
         */
        holdNext(path: RegExp) {
          let held = false;
          let release!: () => void;
          const released = new Promise<void>(resolve => (release = resolve));
          holds.push({ path, hold: () => ((held = true), released) });
          return async () => {
            await expect.poll(() => held, { message: `no request to ${path} was held` }).toBe(true);
            release();
          };
        },
        /** Sets what the browser answers about notifications for the app: granted, or denied. Call before `open`. */
        async notifications(permission: "granted" | "denied") {
          if (permission === "granted") return context.grantPermissions(["notifications"], { origin });
          // Playwright can only grant, so deny through Chromium's own protocol, in this context rather than the default one.
          // The override lasts only while the session that set it stays attached, so it stays for the context's life.
          const pageSession = await context.newCDPSession(page);
          const { targetInfo } = await pageSession.send("Target.getTargetInfo");
          await pageSession.detach();
          const browserSession = await (await sharedBrowser()).newBrowserCDPSession();
          await browserSession.send("Browser.setPermission", {
            permission: { name: "notifications" },
            setting: "denied",
            origin,
            browserContextId: targetInfo.browserContextId,
          });
        },
        /** Waits up to `timeoutMs` until `check` holds, for conditions on the fakes or the API rather than the page. */
        eventually: (check: () => boolean | Promise<boolean>, message = "condition", timeoutMs = 5_000) =>
          pollUntil(timeoutMs, `${message} didn't hold within ${timeoutMs}ms`, async () => ((await check()) ? { value: true } : null)),
        /**
         * A temp folder for real git clones (`clone`, `bare`, `dir`, `git`, `commit`), deleted when the flow ends. A clone's
         * `origin` keeps the URL it's given, but git reaches a local bare repo for it, with `main` pushed (see `offline`).
         */
        scratch: scratchFolder,
        /**
         * Binds the ADO project's repo to a fresh real clone (adding the repo to the fake ADO), so Pipelines and Runs
         * have somewhere to work; answers the Repo Binding's id. The clone's origin is the ADO repo's URL, but fetching
         * and pushing reach a local bare repo, as for every `scratch().clone`.
         */
        async repoBinding(project: string, repo: string, organization = "contoso") {
          const folder = scratchFolder();
          app.ado.addRepo(project, repo, organization);
          const localPath = folder.clone(`${repo}-${crypto.randomUUID()}`, `https://dev.azure.com/${organization}/${project}/_git/${repo}`);
          const res = await app.post("/api/repo-bindings", { project, repo, localPath, baseBranch: "main", worktreeRoot: join(folder.root, "worktrees") });
          if (res.status !== 201) throw new Error(`binding ${project}/${repo} failed: ${res.body.error}`);
          return res.body.id as number;
        },
        /** Ends the flow now rather than after the test, e.g. to check what ending it reports. */
        end,
      };
    },
  };
}

/**
 * The scratch folder, but each clone given an `origin` reaches a local bare repo instead, with `main` pushed to it: the
 * origin URL stays as given (so the app sees the right ADO or GitHub repo), and `url.<bare>.insteadOf` in the clone's
 * config sends git's fetches and pushes to the bare repo, so nothing waits on a real host.
 */
function offline(scratch: ReturnType<typeof createScratch>): ReturnType<typeof createScratch> {
  return {
    ...scratch,
    clone(name, origin) {
      const path = scratch.clone(name, origin);
      if (!origin) return path;
      const remote = scratch.bare(join("origins", `${name}.git`));
      scratch.git(path, "config", `url.${remote}.insteadOf`, origin);
      scratch.git(path, "push", "--quiet", "origin", "main");
      return path;
    },
  };
}
