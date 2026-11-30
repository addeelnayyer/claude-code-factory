import { afterEach, describe, expect, test } from "bun:test";
import { BASELINE } from "../src/server/allowlist.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/** ADO project Web (Agile process) with repo web-app bound to a real clone, an empty Pipeline Features on it, and Work Items. */
async function setUp() {
  h = await createHarness();
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.addRepo("Api", "api");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
    { id: 3, title: "Rate limits", type: "Bug", state: "New", project: "Api" },
  );
  await h.configure(["Web", "Api"]);
  await h.post("/api/backlog/refresh");
  const localPath = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
  const { id } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  return id as number;
}

const board = async () => (await h.get("/api/board")).body;
const buckets = async () => (await board()).pipelines[0].buckets;
const runs = async (workItemId: number) => (await h.get(`/api/work-items/${workItemId}/runs`)).body.runs;
/** Where each placed Work Item is, by Bucket name. */
const placements = async () =>
  Object.fromEntries((await buckets()).flatMap((b: any) => b.workItems.map((w: { id: number }) => [w.id, b.name])));
/**
 * Moves the Work Item and, when the move starts a Run, fails it and waits for it to end, so the Work Item stays in
 * that Bucket instead of advancing on its own, as a finished Run would.
 */
async function move(workItemId: number, bucketId: number) {
  h.claude.hold();
  const res = await h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
  if (res.status === 200 && res.body.runId !== null) {
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(workItemId);
  }
  return res;
}

describe("Adding a Status Bucket", () => {
  test("offers the real states of the Pipeline's project, warning about any a Work Item type doesn't have", async () => {
    const pipelineId = await setUp();

    const res = await h.get(`/api/pipelines/${pipelineId}/states`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: "New", warning: null },
      { name: "Active", warning: null },
      { name: "Resolved", warning: "Resolved isn't a state of Task Work Items, so they can't move into this Bucket." },
      { name: "Closed", warning: null },
      { name: "Removed", warning: "Removed isn't a state of Bug Work Items, so they can't move into this Bucket." },
    ]);
    expect(h.ado.calls.at(-1)).toEqual({ method: "listWorkItemStates", args: [{ tracker: "ado", scope: "contoso", project: "Web" }] });
  });

  test("names every Work Item type missing the state in its warning", async () => {
    const pipelineId = await setUp();
    const process = { "User Story": ["New", "Ready", "Done"], Feature: ["New", "Done"], Bug: ["New", "Done"], Task: ["To Do", "Done"] };
    for (const [type, states] of Object.entries(process)) h.ado.setStates("Web", type, states.map(name => ({ name, closed: name === "Done" })));

    const states = (await h.get(`/api/pipelines/${pipelineId}/states`)).body;

    expect(states.find((s: { name: string }) => s.name === "Ready").warning).toBe(
      "Ready isn't a state of Feature, Bug or Task Work Items, so they can't move into this Bucket.",
    );
    expect(states.map((s: { name: string }) => s.name)).toEqual(["New", "Ready", "Done", "To Do"]);
  });

  test("keeps the state, spelled as ADO spells it, alongside Prompt Buckets in any order", async () => {
    const pipelineId = await setUp();
    const [analyze] = await h.addBuckets(pipelineId, ["Analyze"]);
    const added = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Ready for review", state: "resolved" });

    expect(added.status).toBe(201);
    expect(await buckets()).toEqual([
      { id: analyze, name: "Analyze", kind: "prompt", prompt: "Analyze {workItem}.", allowlist: BASELINE, review: null, model: null, effort: null, postResult: false, workItems: [] },
      { id: added.body.id, name: "Ready for review", kind: "status", state: "Resolved", workItems: [] },
    ]);
  });

  test("has no Allowlist, since it runs nothing", async () => {
    const pipelineId = await setUp();
    const added = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Resolved", state: "Resolved" });

    const saved = await h.put(`/api/buckets/${added.body.id}/allowlist`, { patterns: ["Edit"] });
    expect(saved.status).toBe(409);
    expect(saved.body.error).toBe("Resolved is a Status Bucket. It runs nothing, so it has no Allowlist.");
    expect((await buckets())[0]).not.toHaveProperty("allowlist");
  });

  test("is rejected for a state the project doesn't have, or with a Prompt as well", async () => {
    const pipelineId = await setUp();

    const unknown = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Ship", state: "Shipped" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe("Shipped isn't a state in the Web project.");

    const both = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Ship", state: "Closed", prompt: "Ship {workItem}." });
    expect(both.status).toBe(400);
    expect(both.body.error).toBe("A Bucket either runs a Prompt or sets a state, not both.");

    expect(await buckets()).toEqual([]);
  });

  test("can be renamed and given another state, but a Bucket can't switch between Prompt and Status", async () => {
    const pipelineId = await setUp();
    const [analyze, done] = await h.addBuckets(pipelineId, ["Analyze", "=Closed"]);

    expect((await h.put(`/api/buckets/${done}`, { name: "Resolve", state: "Resolved" })).status).toBe(200);
    expect((await h.put(`/api/buckets/${done}`, { name: "Resolve", state: "Shipped" })).status).toBe(400);

    const toStatus = await h.put(`/api/buckets/${analyze}`, { name: "Analyze", state: "Active" });
    expect(toStatus.status).toBe(409);
    expect(toStatus.body.error).toBe("Analyze is a Prompt Bucket. A Bucket can't switch between Prompt and Status.");
    const toPrompt = await h.put(`/api/buckets/${done}`, { name: "Resolve", prompt: "Resolve {workItem}." });
    expect(toPrompt.status).toBe(409);
    expect(toPrompt.body.error).toBe("Resolve is a Status Bucket. A Bucket can't switch between Prompt and Status.");

    expect((await buckets()).map((b: any) => [b.name, b.kind, b.prompt ?? b.state])).toEqual([
      ["Analyze", "prompt", "Analyze {workItem}."],
      ["Resolve", "status", "Resolved"],
    ]);
  });

  test("can't change its state while it holds Work Items, which ADO has at the old state", async () => {
    const pipelineId = await setUp();
    const [active] = await h.addBuckets(pipelineId, ["=Active"]);
    await move(1, active!);

    const res = await h.put(`/api/buckets/${active}`, { name: "Active", state: "Closed" });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("Active holds Work Items already set to Active. Only an empty Status Bucket can change its state.");
    expect((await h.put(`/api/buckets/${active}`, { name: "Doing", state: "Active" })).status).toBe(200);
  });
});

describe("Moving a Work Item into a Status Bucket", () => {
  test("sets that state in ADO and on the board, and starts no Run", async () => {
    const pipelineId = await setUp();
    const [analyze, resolved] = await h.addBuckets(pipelineId, ["Analyze", "=Resolved"]);
    await move(1, analyze!);

    const res = await move(1, resolved!);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ runId: null });
    expect(h.ado.stateChanges()).toEqual([["contoso", 1, "Resolved"]]);
    expect(h.ado.item(1).state).toBe("Resolved");
    const [, bucket] = await buckets();
    expect(bucket.workItems.map((w: any) => [w.id, w.state, w.run])).toEqual([[1, "Resolved", null]]);
    expect((await runs(1)).map((r: { bucketName: string }) => r.bucketName)).toEqual(["Analyze"]);
    expect(h.claude.specs).toHaveLength(1);
  });

  test("is blocked with ADO's reason when the state isn't valid for the Work Item's type", async () => {
    const pipelineId = await setUp();
    const [resolved] = await h.addBuckets(pipelineId, ["=Resolved"]);

    const res = await move(2, resolved!);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe(
      "Azure DevOps didn't set #2 to Resolved: TF401320: Rule Error for field State. Error code: LimitedToValues. 'Resolved' isn't an allowed value.",
    );
    expect(await placements()).toEqual({});
    expect(h.ado.item(2).state).toBe("Active");
  });

  test("is blocked with ADO's reason when the process doesn't allow the transition", async () => {
    const pipelineId = await setUp();
    const [analyze, closed] = await h.addBuckets(pipelineId, ["Analyze", "=Closed"]);
    await move(1, analyze!);
    h.ado.forbidTransition("Active", "Closed");

    const res = await move(1, closed!);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe(
      "Azure DevOps didn't set #1 to Closed: TF401320: Rule Error for field State. Error code: InvalidTransition. Active can't change to Closed.",
    );
    expect(await placements()).toEqual({ 1: "Analyze" });
    const [bucket] = await buckets();
    expect(bucket.workItems[0].state).toBe("Active");
  });

  test("is blocked with the reason when ADO can't be reached", async () => {
    const pipelineId = await setUp();
    const [closed] = await h.addBuckets(pipelineId, ["=Closed"]);
    h.ado.failWith("Couldn't reach Azure DevOps: offline");

    const res = await move(1, closed!);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("Azure DevOps didn't set #1 to Closed: Couldn't reach Azure DevOps: offline");
    expect(await placements()).toEqual({});
  });

  test("follows forward-only and the other move rules, checked before ADO is asked", async () => {
    const pipelineId = await setUp();
    const [analyze, active, review, closed] = await h.addBuckets(pipelineId, ["Analyze", "=Active", "?Review", "=Closed"]);
    const expectBlocked = async (workItemId: number, bucketId: number, reason: string) => {
      const res = await move(workItemId, bucketId);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(reason);
    };

    await expectBlocked(1, active!, "Work Items enter Features at its first Bucket, Analyze.");
    await expectBlocked(3, analyze!, "#3 is in the Api project, but Features works in Web.");
    await move(1, analyze!);
    await expectBlocked(1, closed!, "#1 can only move to the next Bucket, Active.");
    expect((await move(1, active!)).status).toBe(200);
    await expectBlocked(1, active!, "#1 is already in Active.");
    await expectBlocked(1, analyze!, "#1 can only move to the next Bucket, Review.");
    expect(h.ado.stateChanges()).toEqual([["contoso", 1, "Active"]]);

    await h.review(review!);
    expect((await move(1, review!)).status).toBe(200);
    expect((await move(1, closed!)).status).toBe(200);
    await expectBlocked(1, closed!, "#1 is already in Closed.");
    expect(await placements()).toEqual({ 1: "Closed" });
  });

  test("refuses a second move of the same Work Item while ADO is still answering the first", async () => {
    const pipelineId = await setUp();
    const [active] = await h.addBuckets(pipelineId, ["=Active"]);

    const [first, second] = await Promise.all([move(1, active!), move(1, active!)]);

    expect([first.status, second.status]).toEqual([200, 409]);
    expect(second.body.error).toBe("#1 is already moving. Wait for Azure DevOps to answer.");
    expect(h.ado.stateChanges()).toEqual([["contoso", 1, "Active"]]);
  });

  test("works as a Pipeline's first Bucket, straight from the Backlog", async () => {
    const pipelineId = await setUp();
    const [active] = await h.addBuckets(pipelineId, ["=Active", "?Analyze"]);

    expect((await move(2, active!)).status).toBe(200);
    expect(await placements()).toEqual({ 2: "Active" });
    expect((await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id)).toEqual([1, 3]);
  });

  test("leaves nothing to retry, since a Status Bucket runs nothing", async () => {
    const pipelineId = await setUp();
    const [active] = await h.addBuckets(pipelineId, ["=Active"]);
    await move(1, active!);

    const res = await h.post("/api/work-items/1/retry");

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("Active is a Status Bucket, so it has no Run to retry.");
    expect(await runs(1)).toEqual([]);
  });
});

test("moving a Work Item into a Prompt Bucket never changes its ADO state", async () => {
  const pipelineId = await setUp();
  const [analyze, implement] = await h.addBuckets(pipelineId, ["Analyze", "Implement"]);

  await move(1, analyze!);
  await move(1, implement!);

  expect(h.ado.stateChanges()).toEqual([]);
  expect(h.ado.item(1).state).toBe("Active");
  expect((await runs(1)).map((r: { bucketName: string }) => r.bucketName)).toEqual(["Analyze", "Implement"]);
});
