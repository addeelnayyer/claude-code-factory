import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch> | undefined;
let pipelineId: number;
let sse: Awaited<ReturnType<Harness["events"]>> | undefined;
afterEach(async () => {
  sse?.close();
  sse = undefined;
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

/** ADO project Web with repo web-app bound to a real clone, Work Items 1 and 2, and a Pipeline Features with the given Buckets. */
async function setUp(specs: string[], { runLimit = 10 } = {}) {
  h = await createHarness();
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "User Story", state: "Active", project: "Web" },
  );
  await h.configure(["Web"], { runLimit });
  await h.post("/api/backlog/refresh");
  const localPath = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
  scratch.git(localPath, "config", `url.${scratch.bare("remote.git")}.insteadOf`, "https://dev.azure.com/contoso/Web/_git/web-app"); // never the network
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot: join(scratch.root, "worktrees") });
  ({ id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body);
  const ids = await h.addBuckets(pipelineId, specs);
  sse = await h.events();
  return ids;
}

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const workItem = async (workItemId: number) =>
  (await h.get("/api/board")).body.pipelines.flatMap((p: any) => p.buckets).flatMap((b: any) => b.workItems).find((w: any) => w.id === workItemId);
const inboxOf = async (workItemId: number) => (await workItem(workItemId))?.inbox;

describe("The Inbox", () => {
  test("holds a Work Item whose Run finished in its Pipeline's last Bucket at the end of the Pipeline", async () => {
    const [analyze] = await setUp(["Analyze"]);
    await move(1, analyze!);
    await h.settledRun(1);
    expect(await inboxOf(1)).toBe("end_of_pipeline");
  });

  test("holds a Work Item whose Run finished but couldn't advance as ready to advance", async () => {
    const [analyze] = await setUp(["Analyze", "?Implement"]);
    await move(1, analyze!);
    await h.settledRun(1);
    expect(await inboxOf(1)).toBe("ready_to_advance");
  });

  test("holds a Work Item whose Run failed, and one whose Run awaits approval, but not one whose Run is going", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);
    expect(await inboxOf(1)).toBe("failed");

    await move(2, analyze!);
    const fake = await h.claude.nextRun();
    expect(await inboxOf(2)).toBeNull();
    void fake.ask("Bash", { command: "git push" });
    await pollUntil(1000, "#2 isn't awaiting approval", async () => ((await inboxOf(2)) === "awaiting_approval" ? { value: true } : null));
  });

  test("doesn't hold a Work Item whose Run is queued", async () => {
    const [analyze] = await setUp(["Analyze"], { runLimit: 1 });
    h.claude.hold();
    await move(1, analyze!);
    await h.claude.nextRun();
    await move(2, analyze!);
    expect((await workItem(2)).run.status).toBe("queued");
    expect(await inboxOf(2)).toBeNull();
  });

  test("doesn't hold a Work Item with no Run", async () => {
    // A Status Bucket runs nothing, and the next Bucket can't accept the Work Item, so it stays.
    const [closed] = await setUp(["=Closed", "?Analyze"]);
    expect((await move(1, closed!)).status).toBe(200);
    expect((await workItem(1)).run).toBeNull();
    expect(await inboxOf(1)).toBeNull();
  });
});

const dismiss = (runId: number) => h.post(`/api/runs/${runId}/dismiss`);

describe("Dismiss", () => {
  test("takes a Run that finished in the last Bucket out of the Inbox, leaving its Work Item in that Bucket, for good", async () => {
    const [analyze] = await setUp(["Analyze"]);
    await move(1, analyze!);
    const run = await h.settledRun(1);

    expect((await dismiss(run.id)).status).toBe(200);
    expect(await inboxOf(1)).toBeNull();
    expect(await h.bucketOf(1)).toBe("Analyze");
    expect((await workItem(1)).run.id).toBe(run.id);
    await h.post("/api/backlog/refresh");
    expect(await inboxOf(1)).toBeNull();
  });

  test("of a Run whose Bucket is no longer the last puts it back in the Inbox, ready to advance, and is then refused", async () => {
    const [analyze] = await setUp(["Analyze"]);
    await move(1, analyze!);
    const run = await h.settledRun(1);
    await dismiss(run.id);

    await h.addBuckets(pipelineId, ["?Ship"]);
    expect(await inboxOf(1)).toBe("ready_to_advance");
    expect((await dismiss(run.id)).status).toBe(409);
  });

  test("is refused for a Run that failed, finished with a next Bucket, is still going, isn't the latest, or doesn't exist", async () => {
    const [analyze] = await setUp(["Analyze", "?Implement"]);
    h.claude.hold();
    await move(1, analyze!);
    const fake = await h.claude.nextRun();
    const going = (await workItem(1)).run.id;
    expect((await dismiss(going)).body.error).toBe("#1's Run in Analyze didn't finish in the last Bucket of Features, so it can't be Dismissed.");
    fake.exit("Claude crashed.");
    const failed = await h.settledRun(1);
    expect((await dismiss(failed.id)).status).toBe(409);

    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);
    (await h.claude.nextRun()).succeed();
    const finished = await h.endedRuns(1, 2);
    expect(await inboxOf(1)).toBe("ready_to_advance");
    expect((await dismiss(finished[1].id)).status).toBe(409);
    const old = await dismiss(failed.id);
    expect([old.status, old.body.error]).toEqual([409, "That Run isn't its Work Item's latest, so there's nothing to Dismiss."]);

    const missing = await dismiss(9999);
    expect([missing.status, missing.body.error]).toEqual([404, "That Run doesn't exist."]);
  });

  test("of a Run already Dismissed changes nothing", async () => {
    const [analyze] = await setUp(["Analyze"]);
    await move(1, analyze!);
    const run = await h.settledRun(1);
    expect((await dismiss(run.id)).status).toBe(200);
    expect((await dismiss(run.id)).status).toBe(200);
    expect(await inboxOf(1)).toBeNull();
  });

  test("closes the Work Item's Sticky Notification and updates the board", async () => {
    const [analyze] = await setUp(["Analyze"]);
    expect((await h.post("/api/push/subscriptions", { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } })).status).toBe(201);
    await move(1, analyze!);
    expect((await h.nextPushes())[0]!.options.body).toBe("Analyze finished. It's the last Bucket in Features.");
    const run = await h.settledRun(1);
    await sse!.take("board.changed");

    await dismiss(run.id);
    expect((await sse!.next("notification.cleared")).data).toEqual({ tag: "work-item-1" });
    expect((await sse!.take("board.changed", 50)).length).toBeGreaterThan(0);
  });

  test("hides only that Run: a later Run of the Work Item that needs the user is in the Inbox", async () => {
    const [analyze] = await setUp(["Analyze"]);
    await move(1, analyze!);
    const run = await h.settledRun(1);
    await dismiss(run.id);

    const [ship] = await h.addBuckets(pipelineId, ["Ship"]);
    h.claude.hold();
    await move(1, ship!);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.endedRuns(1, 2);
    expect(await inboxOf(1)).toBe("failed");
  });
});

describe("Clean Up", () => {
  test("takes a Work Item whose Run finished in the last Bucket out of the Inbox and back to the Backlog", async () => {
    const [analyze] = await setUp(["Analyze"]);
    await move(1, analyze!);
    await h.settledRun(1);
    expect(await inboxOf(1)).toBe("end_of_pipeline");

    // As the Inbox does: confirm losing what the losses preview shows (here the scratch clone has no remote).
    const { uncommittedFiles, unpushedCommits } = (await h.get("/api/work-items/1/clean-up")).body;
    expect((await h.post("/api/work-items/1/clean-up", { uncommittedFiles, unpushedCommits })).status).toBe(200);
    expect(await workItem(1)).toBeUndefined();
    expect((await h.get("/api/backlog")).body.workItems.map((w: any) => w.id)).toContain(1);
  });
});
