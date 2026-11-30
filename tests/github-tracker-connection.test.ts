import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { PushMessage } from "../src/server/push/sender.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

const PAT_SETUP_COMMAND = "security add-generic-password -U -s claude-code-factory-github -a github-pat -w";

let h: Harness;
let sse: Awaited<ReturnType<Harness["events"]>> | undefined;
let scratch: ReturnType<typeof createScratch> | undefined;
afterEach(async () => {
  sse?.close();
  sse = undefined;
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

const SUBSCRIPTION = { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } };
const SIGNED_OUT = "Not signed in to GitHub.";
const REJECTED = "GitHub rejected the credentials (HTTP 401).";

/** GitHub only: the repositories, and no ADO organization. */
const configureGitHub = (repositories = ["octo/web"]) => h.configure([], { organization: "", repositories });

/** GitHub configured with octo/web holding issue #12, the browser subscribed to push, and the app open on the SSE stream. */
async function setUp({ instanceName }: { instanceName?: string } = {}) {
  h = await createHarness({ instanceName });
  h.github.add({ repo: "octo/web", number: 12, title: "Login page" });
  expect((await configureGitHub()).status).toBe(200);
  expect((await h.post("/api/push/subscriptions", SUBSCRIPTION)).status).toBe(201);
  sse = await h.events();
}

const connections = async () => (await h.get("/api/tracker-connections")).body as any[];
const github = async () => (await connections()).find(c => c.tracker === "github");
const refresh = () => h.post("/api/backlog/refresh");
const checkAgain = () => h.post("/api/tracker-connections/github/check");

describe("GitHub's Tracker Connection", () => {
  test("is listed only once a repository is configured, and ADO's only once an organization is", async () => {
    h = await createHarness();
    expect(await connections()).toEqual([]);
    await configureGitHub();
    expect((await connections()).map(c => c.tracker)).toEqual(["github"]);
    await h.configure(["Web"], { repositories: ["octo/web"] });
    expect((await connections()).map(c => c.tracker)).toEqual(["ado", "github"]);
  });

  test("is checked as soon as the server starts, once a repository is configured", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "app.sqlite");
    h = await createHarness({ dbPath });
    await configureGitHub();
    await h.close();

    h = await createHarness({ dbPath });
    const checked = await pollUntil(1000, "GitHub wasn't checked on start", async () => {
      const connection = await github();
      return connection.condition ? { value: connection } : null;
    });
    expect(checked).toMatchObject({ condition: "connected", source: "gh" });
    expect(h.github.calls).toEqual([{ method: "checkConnection", args: ["octo/web"] }]);
    expect(h.ado.calls).toEqual([]);
  });

  test("is checked as soon as Settings turn GitHub on, and not again while it stays on", async () => {
    h = await createHarness();
    await configureGitHub();
    const checked = await pollUntil(1000, "GitHub wasn't checked once turned on", async () => {
      const connection = await github();
      return connection.condition ? { value: connection } : null;
    });
    expect(checked).toMatchObject({ condition: "connected", source: "gh" });
    await configureGitHub(["octo/web", "octo/mobile"]);
    expect(h.github.calls).toEqual([{ method: "checkConnection", args: ["octo/web"] }]);
  });

  test("is Connected through gh after a call GitHub answers", async () => {
    await setUp();
    expect((await refresh()).status).toBe(200);
    expect(await github()).toMatchObject({ condition: "connected", source: "gh", error: null, fixes: [] });
  });

  test("is Connected through the PAT when that's what signed the call", async () => {
    await setUp();
    h.github.source = "pat";
    await refresh();
    expect(await github()).toMatchObject({ condition: "connected", source: "pat" });
  });

  test("is Signed out when there's neither a gh session nor a PAT, with both fixes", async () => {
    await setUp();
    h.github.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    expect(await github()).toMatchObject({ condition: "signed-out", source: null, error: SIGNED_OUT, fixes: ["gh auth login", PAT_SETUP_COMMAND] });
  });

  test("is Refused when GitHub rejects the gh sign-in, fixed by gh auth login", async () => {
    await setUp();
    h.github.failWith(REJECTED, "rejected");
    await refresh();
    expect(await github()).toMatchObject({ condition: "refused", source: "gh", error: REJECTED, fixes: ["gh auth login"] });
  });

  test("is Refused when GitHub rejects the PAT, fixed by storing a new one", async () => {
    await setUp();
    h.github.source = "pat";
    h.github.failWith(REJECTED, "rejected");
    await refresh();
    expect(await github()).toMatchObject({ condition: "refused", source: "pat", fixes: [PAT_SETUP_COMMAND] });
  });

  test("is kept apart from ADO's: GitHub failing leaves ADO Connected", async () => {
    h = await createHarness();
    h.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
    await h.configure(["Web"], { repositories: ["octo/web"] });
    h.github.failWith(REJECTED, "rejected");
    await refresh();
    const [ado, gh] = await connections();
    expect(ado).toMatchObject({ tracker: "ado", condition: "connected", source: "az" });
    expect(gh).toMatchObject({ tracker: "github", condition: "refused" });
  });

  test("is updated by every call the board makes to GitHub, such as an issue's Children", async () => {
    await setUp();
    await refresh();
    const [issue] = (await h.get("/api/backlog")).body.workItems;
    h.github.failWith(SIGNED_OUT, "signed-out");
    expect((await h.get(`/api/work-items/${issue.id}/children`)).status).toBe(502);
    expect(await github()).toMatchObject({ condition: "signed-out" });
  });

  test("isn't changed by what the board answers without calling GitHub, such as an issue's States", async () => {
    await setUp();
    await refresh();
    const [issue] = (await h.get("/api/backlog")).body.workItems;
    h.github.failWith(SIGNED_OUT, "signed-out");
    await checkAgain();
    h.github.failWith(null);
    expect((await h.get(`/api/work-items/${issue.id}/states`)).status).toBe(200);
    expect(await github()).toMatchObject({ condition: "signed-out" });
  });

  test("is pushed through the events stream whenever it's updated", async () => {
    await setUp();
    await refresh();
    expect((await sse!.next("tracker-connection.changed")).data).toMatchObject({ tracker: "github", condition: "connected", source: "gh" });
  });
});

describe("Check again on GitHub", () => {
  test("tests GitHub straight away and answers with the updated connection", async () => {
    await setUp();
    h.github.failWith(SIGNED_OUT, "signed-out");
    const failed = await checkAgain();
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ tracker: "github", condition: "signed-out", error: SIGNED_OUT });
    expect(h.github.calls.at(-1)).toEqual({ method: "checkConnection", args: ["octo/web"] });

    h.github.failWith(null);
    expect((await checkAgain()).body).toMatchObject({ condition: "connected", source: "gh", error: null });
  });

  test("is answered 409 until a repository is configured", async () => {
    h = await createHarness();
    await h.configure(["Web"]);
    expect((await checkAgain()).status).toBe(409);
  });

  test("doesn't count as a board change", async () => {
    await setUp();
    await checkAgain();
    expect(await sse!.take("board.changed")).toEqual([]);
  });
});

describe("Losing GitHub's Tracker Connection", () => {
  const lost = (title: string, body: string): PushMessage => ({
    title,
    options: { tag: "tracker-github", body, requireInteraction: true, data: { url: "/" } },
  });

  test("raises one Sticky Notification naming GitHub and the Instance, however many failures follow", async () => {
    await setUp({ instanceName: "personal" });
    await refresh();
    h.github.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    await checkAgain();
    h.github.failWith(REJECTED, "rejected");
    await refresh();
    expect(h.push.take()).toEqual([lost("[personal] GitHub", `Signed out: ${SIGNED_OUT}`)]);
  });

  test("is cleared once Connected again", async () => {
    await setUp();
    h.github.failWith(SIGNED_OUT, "signed-out");
    await refresh();
    h.github.failWith(null);
    await checkAgain();
    expect((await sse!.next("notification.cleared")).data).toEqual({ tag: "tracker-github" });
  });
});
