// The flow harness itself: what every flow test leans on.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

describe("Flow harness", () => {
  test("a Work Item the Tracker gains while the page is open shows over the live stream, without a reload", async () => {
    const flow = await flows.start();
    await flow.configure(["Web"]);
    await flow.open("#/backlog");
    const backlog = flow.page.getByRole("region", { name: "Backlog" });
    await expect(backlog.getByRole("button", { name: "Refresh" })).toBeVisible();

    flow.ado.add({ id: 7, title: "Arrived later", type: "Task", state: "Active", project: "Web" });
    await flow.post("/api/backlog/refresh");

    await expect(backlog.getByText("Arrived later")).toBeVisible();
  });

  test("a held Run is driven by the test and its Transcript shows live in the drawer", async () => {
    const flow = await flows.start();
    flow.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
    await flow.configure(["Web"]);
    await flow.post("/api/backlog/refresh");
    const repoBindingId = await flow.repoBinding("Web", "web-app");
    const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
    const [analyze] = await flow.addBuckets(pipelineId, ["Analyze"]);
    flow.claude.hold();
    await flow.put("/api/work-items/1/placement", { bucketId: analyze });
    const run = await flow.claude.nextRun();

    await flow.open("#/work-item/1");
    run.say("m-1", "Looking around the login code.");

    // The card on the board shows the latest line too, so look in the Run History tab for the Analyze Run.
    await expect(flow.page.getByRole("tabpanel", { name: /^Analyze/ }).getByText("Looking around the login code.")).toBeVisible();
    run.succeed();
  });

  test("a failing sign-in check shows in the Nav once checked again", async () => {
    const flow = await flows.start();
    await flow.open();
    await expect(flow.page.getByRole("navigation").getByRole("button", { name: "Claude", exact: true })).toBeVisible();

    flow.signIn.outcome = { condition: "signed-out", error: "Not logged in · Please run /login" };
    await flow.post("/api/claude-connection/check");

    await expect(flow.page.getByRole("navigation").getByRole("button", { name: /Claude signed out/i })).toBeVisible();
  });

  test("answers a native confirm, accepting or dismissing it", async () => {
    const flow = await flows.start();
    await flow.open();

    const accepted = flow.answerConfirm();
    expectValue(await flow.page.evaluate(() => confirm("Delete it?"))).toBe(true);
    expectValue(await accepted).toBe("Delete it?");

    void flow.answerConfirm({ accept: false });
    expectValue(await flow.page.evaluate(() => confirm("Delete it?"))).toBe(false);
  });

  test("grants or denies notification permission", async () => {
    const granted = await flows.start();
    await granted.notifications("granted");
    await granted.open();
    expectValue(await granted.page.evaluate(() => Notification.permission)).toBe("granted");

    const denied = await flows.start();
    await denied.notifications("denied");
    await denied.open();
    expectValue(await denied.page.evaluate(() => Notification.permission)).toBe("denied");
  });

  test("a browser request to any other host is refused and fails the test", async () => {
    const flow = await flows.start();
    await flow.open();

    const reached = await flow.page.evaluate(() => fetch("https://example.com/").then(() => true, () => false));

    expectValue(reached).toBe(false);
    await expectValue(flow.end()).rejects.toThrow("The browser asked for hosts other than the app:\nhttps://example.com/");
  });

  test("a bound clone's origin names the ADO repo but fetches from a local remote, at once", async () => {
    const flow = await flows.start();
    await flow.configure(["Web"]);
    const id = await flow.repoBinding("Web", "web-app");
    const { localPath } = ((await flow.get("/api/repo-bindings")).body as { id: number; localPath: string }[]).find(b => b.id === id)!;
    const git = flow.scratch().git;

    const started = performance.now();
    git(localPath, "fetch", "--quiet", "origin", "main");
    const tookMs = performance.now() - started;

    expectValue(git(localPath, "config", "--get", "remote.origin.url")).toBe("https://dev.azure.com/contoso/Web/_git/web-app");
    expectValue(git(localPath, "rev-parse", "origin/main")).toBe(git(localPath, "rev-parse", "main"));
    expectValue(tookMs).toBeLessThan(2_000);
  });

  test("a scratch clone with an origin can be pushed to and fetched from, offline", async () => {
    const flow = await flows.start();
    const scratch = flow.scratch();
    const clone = scratch.clone("api", "https://github.com/octo/api");

    scratch.commit(clone, "A change");
    scratch.git(clone, "push", "--quiet", "origin", "main");
    scratch.git(clone, "fetch", "--quiet", "origin");

    expectValue(scratch.git(clone, "rev-parse", "origin/main")).toBe(scratch.git(clone, "rev-parse", "main"));
  });

  test("each flow starts from a fresh database and fresh fakes", async () => {
    const first = await flows.start();
    first.ado.add({ id: 1, title: "Only in the first", type: "Task", state: "Active", project: "Web" });
    await first.configure(["Web"]);
    await first.post("/api/backlog/refresh");

    const second = await flows.start();
    expectValue((await second.get("/api/settings")).body.projects).toEqual([]);
    expectValue(second.ado).not.toBe(first.ado);
  });
});
