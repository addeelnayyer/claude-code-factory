import { afterEach, describe, expect, test } from "bun:test";
import type { PushMessage } from "../src/server/push/sender.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/**
 * GitHub repository octo/web bound to a real clone, open issues 12 and 13 assigned to the user in the Backlog, the
 * browser subscribed to push, and an empty Pipeline Features on it. Answers the Pipeline's id and the Work Items' ids.
 */
async function setUp() {
  h = await createHarness();
  scratch = createScratch();
  await h.configure([], { organization: "", repositories: ["octo/web"] });
  h.github.add({ repo: "octo/web", number: 12, title: "Login page" }, { repo: "octo/web", number: 13, title: "Logout" });
  await h.post("/api/backlog/refresh");
  const localPath = scratch.clone("web", "git@github.com:octo/web.git");
  const binding = await h.post("/api/repo-bindings", { tracker: "github", repo: "octo/web", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  expect((await h.post("/api/push/subscriptions", { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } })).status).toBe(201);
  const items = (await h.get("/api/backlog")).body.workItems as { id: number; number: number }[];
  const idOf = (number: number) => items.find(w => w.number === number)!.id;
  return { pipelineId: pipelineId as number, twelve: idOf(12), thirteen: idOf(13) };
}

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const buckets = async () => (await h.get("/api/board")).body.pipelines[0].buckets;
const shown = (workItemId: number, title: string, body: string): PushMessage => ({
  title: `#${workItemId} ${title}`,
  options: { tag: `work-item-${workItemId}`, body, requireInteraction: true, data: { url: `/#/work-item/${workItemId}` } },
});

describe("Adding a Status Bucket to a GitHub Pipeline", () => {
  test("offers exactly GitHub's three States", async () => {
    const { pipelineId } = await setUp();

    const res = await h.get(`/api/pipelines/${pipelineId}/states`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: "Open", warning: null },
      { name: "Closed as completed", warning: null },
      { name: "Closed as not planned", warning: null },
    ]);
    expect(h.ado.calls).toEqual([]);
  });

  test("keeps the State as GitHub's board spells it, and refuses any other", async () => {
    const { pipelineId } = await setUp();

    const added = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Won't do", state: "closed as NOT planned" });
    const closed = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Done", state: "Closed" });

    expect(added.status).toBe(201);
    expect(closed.status).toBe(400);
    expect(closed.body.error).toBe("Closed isn't a state in octo/web.");
    expect(await buckets()).toEqual([{ id: added.body.id, name: "Won't do", kind: "status", state: "Closed as not planned", workItems: [] }]);
  });
});

describe("Moving a GitHub Work Item into a Status Bucket", () => {
  test("closes the issue as completed, and starts no Run", async () => {
    const { pipelineId, twelve } = await setUp();
    const [done] = await h.addBuckets(pipelineId, ["=Closed as completed"]);

    const res = await move(twelve, done!);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ runId: null });
    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "closed", reason: "completed" }]);
    const [bucket] = await buckets();
    expect(bucket.workItems.map((w: any) => [w.id, w.state, w.run])).toEqual([[twelve, "Closed as completed", null]]);
    expect(h.claude.specs).toEqual([]);
  });

  test("closes the issue as not planned", async () => {
    const { pipelineId, twelve } = await setUp();
    const [wontDo] = await h.addBuckets(pipelineId, ["=Closed as not planned"]);

    expect((await move(twelve, wontDo!)).status).toBe(200);

    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "closed", reason: "not_planned" }]);
    expect(h.github.issue("octo/web", 12)).toMatchObject({ state: "closed", stateReason: "not_planned" });
  });

  test("reopens an issue closed in GitHub since the board last looked", async () => {
    const { pipelineId, twelve } = await setUp();
    const [open] = await h.addBuckets(pipelineId, ["=Open"]);
    h.github.update("octo/web", 12, { state: "closed", stateReason: "completed" });

    expect((await move(twelve, open!)).status).toBe(200);

    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "open", reason: null }]);
    expect(h.github.issue("octo/web", 12).state).toBe("open");
  });

  test("leaves an issue already in the Bucket's State untouched", async () => {
    const { pipelineId, twelve, thirteen } = await setUp();
    const [open] = await h.addBuckets(pipelineId, ["=Open", "?Implement"]);
    const pipeline2 = (await h.post("/api/pipelines", { name: "Triage", repoBindingId: (await h.get("/api/repo-bindings")).body[0].id })).body.id;
    const [done] = await h.addBuckets(pipeline2, ["=Closed as completed"]);
    h.github.update("octo/web", 13, { state: "closed", stateReason: "completed" });

    expect((await move(twelve, open!)).status).toBe(200);
    expect((await move(thirteen, done!)).status).toBe(200);

    expect(h.github.stateWrites).toEqual([]);
    expect(await h.bucketOf(twelve)).toBe("Open");
    expect(await h.bucketOf(thirteen)).toBe("Closed as completed");
  });

  test("closes an issue closed for the other reason with the Bucket's reason", async () => {
    const { pipelineId, twelve } = await setUp();
    const [done] = await h.addBuckets(pipelineId, ["=Closed as completed"]);
    h.github.update("octo/web", 12, { state: "closed", stateReason: "not_planned" });

    expect((await move(twelve, done!)).status).toBe(200);

    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "closed", reason: "completed" }]);
  });

  test("is blocked with GitHub's reason when GitHub refuses, leaving the Work Item where it was", async () => {
    const { pipelineId, twelve } = await setUp();
    const [done] = await h.addBuckets(pipelineId, ["=Closed as completed"]);
    h.github.failStateWriteWith("Resource not accessible by integration");

    const res = await move(twelve, done!);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe(`GitHub didn't set #${twelve} to Closed as completed: Resource not accessible by integration`);
    expect((await buckets())[0].workItems).toEqual([]);
    expect(h.github.issue("octo/web", 12).state ?? "open").toBe("open");
  });
});

describe("A GitHub Status Bucket", () => {
  test("advances its Work Item on its own once GitHub accepts the State", async () => {
    const { pipelineId, twelve } = await setUp();
    const [open] = await h.addBuckets(pipelineId, ["=Open", "Implement"]);

    expect((await move(twelve, open!)).status).toBe(200);

    await h.arrivesIn(twelve, "Implement");
    expect((await h.endedRuns(twelve, 1)).map(r => [r.bucketName, r.status])).toEqual([["Implement", "finished"]]);
  });

  test("is entered on its own once a Run before it finishes, closing the issue", async () => {
    const { pipelineId, twelve } = await setUp();
    const [analyze] = await h.addBuckets(pipelineId, ["Analyze", "=Closed as completed"]);

    expect((await move(twelve, analyze!)).status).toBe(200);

    await h.arrivesIn(twelve, "Closed as completed");
    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "closed", reason: "completed" }]);
    await Bun.sleep(20);
    expect(h.push.take()).toEqual([]);
  });

  test("leaves the Work Item in place, with GitHub's reason, when GitHub refuses the next State", async () => {
    const { pipelineId, twelve } = await setUp();
    const [open] = await h.addBuckets(pipelineId, ["=Open", "=Closed as not planned"]);
    h.github.failStateWriteWith("Resource not accessible by integration");

    expect((await move(twelve, open!)).status).toBe(200);

    expect(await h.nextPushes()).toEqual([
      shown(
        twelve,
        "Login page",
        `#${twelve} is Open in GitHub, but it can't move on to Closed as not planned: GitHub didn't set #${twelve} to Closed as not planned: Resource not accessible by integration`,
      ),
    ]);
    expect(await h.bucketOf(twelve)).toBe("Open");
    expect(h.github.issue("octo/web", 12).state ?? "open").toBe("open");
  });
});
