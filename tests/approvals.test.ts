import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BASELINE } from "../src/server/allowlist.ts";
import { MIGRATIONS, openDatabase } from "../src/server/db.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

const PUSH = { command: "git push origin ado/1-login" };

/**
 * ADO project Web with repo web-app bound to a real clone, a Pipeline with Prompt Bucket Analyze → Status Bucket Closed,
 * and Work Items 1 and 2. A finished Run in Analyze advances its Work Item into Closed, which starts no further Run.
 */
async function setUp(opts: { dbPath?: string } = {}) {
  h = await createHarness(opts);
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
  );
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", {
    project: "Web",
    repo: "web-app",
    localPath: clone,
    baseBranch: "main",
    worktreeRoot: join(scratch.root, "worktrees"),
  });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const analyze = (await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}." })).body.id;
  await h.review(analyze);
  const closed = (await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Closed", state: "Closed" })).body.id;
  return [analyze, closed] as [number, number];
}

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const board = async () => (await h.get("/api/board")).body;
const bucket = async (id: number) => (await board()).pipelines.flatMap((p: any) => p.buckets).find((b: any) => b.id === id);
const cardRun = async (bucketId: number, workItemId: number) => (await bucket(bucketId)).workItems.find((w: any) => w.id === workItemId).run;

/** Starts a held Run for Work Item 1 in `bucketId` that asks to push, and returns the Run with its pending approval. */
async function askToPush(bucketId: number) {
  h.claude.hold();
  const { body } = await move(1, bucketId);
  const fake = await h.claude.nextRun();
  const decision = fake.ask("Bash", PUSH);
  const approval = await pendingApproval(bucketId);
  return { runId: body.runId as number, fake, decision, approval };
}

/** The first unanswered approval (for `toolName`, if given) Work Item 1's card is waiting on, once there is one. */
async function pendingApproval(bucketId: number, toolName?: string) {
  for (let i = 0; i < 200; i++) {
    const run = await cardRun(bucketId, 1);
    const approval = run?.approvals.find((a: any) => a.decision === null && (!toolName || a.toolName === toolName));
    if (approval) return approval;
    await Bun.sleep(5);
  }
  throw new Error("no approval requested");
}

describe("A Prompt Bucket's Allowlist", () => {
  test("starts with the read-only baseline, and can be edited", async () => {
    const [analyze] = await setUp();
    expect((await bucket(analyze)).allowlist).toEqual(BASELINE);

    const saved = await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", " Edit ", "Bash(bun test:*)", "Edit"] });
    expect(saved.status).toBe(200);
    expect((await bucket(analyze)).allowlist).toEqual(["Read", "Edit", "Bash(bun test:*)"]);
  });

  test("refuses entries that aren't text, and Buckets that don't exist", async () => {
    const [analyze] = await setUp();
    expect((await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", ""] })).body.error).toBe("Each Allowlist entry needs a tool pattern.");
    expect((await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: "Read" })).status).toBe(400);
    expect((await h.put("/api/buckets/999/allowlist", { patterns: [] })).status).toBe(404);
  });

  test("is passed to each Run in that Bucket", async () => {
    const [analyze] = await setUp();
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", "Edit"] });
    await move(1, analyze);
    await h.settledRun(1);
    expect(h.claude.specs[0]!.allowedTools).toEqual(["Read", "Edit"]);
  });
});

describe("When Claude asks for a tool that isn't allowed", () => {
  test("the Run awaits approval, with the request on its card, in its history and over SSE", async () => {
    const [analyze, closed] = await setUp();
    const events = await h.events();
    const { runId, fake, decision, approval } = await askToPush(analyze);

    expect(approval).toMatchObject({ runId, toolName: "Bash", input: PUSH, pattern: "Bash(git push origin ado/1-login)", decision: null });
    expect((await cardRun(analyze, 1)).status).toBe("awaiting_approval");
    expect((await h.get(`/api/runs/${runId}`)).body).toMatchObject({ status: "awaiting_approval", approvals: [{ id: approval.id }] });
    await events.next("run.changed"); // queued
    await events.next("run.changed"); // started
    expect((await events.next("run.changed")).data).toEqual({ runId, workItemId: 1, status: "awaiting_approval" });
    expect((await move(1, closed)).body.error).toBe("#1 has a Run in progress in Analyze. Wait for it to end.");

    await h.post(`/api/approvals/${approval.id}`, { decision: "deny" });
    await decision;
    fake.succeed();
    await h.settledRun(1);
    events.close();
  });

  test("Approve lets the call go ahead, adds its pattern to the Allowlist, and the next Run doesn't ask", async () => {
    const [analyze] = await setUp();
    const { runId, fake, decision, approval } = await askToPush(analyze);

    expect((await h.post(`/api/approvals/${approval.id}`, { decision: "approve" })).status).toBe(200);
    expect(await decision).toEqual({ behavior: "allow" });
    expect((await cardRun(analyze, 1)).status).toBe("running");
    expect((await bucket(analyze)).allowlist).toEqual([...BASELINE, "Bash(git push origin ado/1-login)"]);
    // Claude asks again in the same Run: the Allowlist already has it.
    expect(await fake.ask("Bash", PUSH)).toEqual({ behavior: "allow" });
    fake.succeed();
    await h.settledRun(1);
    expect((await h.get(`/api/runs/${runId}`)).body.approvals).toMatchObject([{ id: approval.id, decision: "approved" }]);

    await move(2, analyze);
    expect((await h.claude.nextRun()).spec.allowedTools).toContain("Bash(git push origin ado/1-login)");
  });

  test("Deny returns a denial to Claude, and the Run continues", async () => {
    const [analyze] = await setUp();
    const { fake, decision, approval } = await askToPush(analyze);

    expect((await h.post(`/api/approvals/${approval.id}`, { decision: "deny" })).status).toBe(200);
    expect(await decision).toEqual({ behavior: "deny", message: "The user denied this tool call." });
    expect((await cardRun(analyze, 1)).status).toBe("running");
    expect((await bucket(analyze)).allowlist).toEqual(BASELINE);

    fake.succeed({ result: "Done without pushing." });
    expect(await h.settledRun(1)).toMatchObject({ status: "finished", summary: "Done without pushing." });
  });

  test("the Run awaits approval until every pending request is answered", async () => {
    const [analyze] = await setUp();
    const { fake, approval } = await askToPush(analyze);
    const second = fake.ask("Write", { file_path: "/tmp/x" });
    for (let i = 0; i < 200 && (await cardRun(analyze, 1)).approvals.length < 2; i++) await Bun.sleep(5);
    const [, write] = (await cardRun(analyze, 1)).approvals;
    expect(write).toMatchObject({ toolName: "Write", pattern: "Write" });

    await h.post(`/api/approvals/${approval.id}`, { decision: "deny" });
    expect((await cardRun(analyze, 1)).status).toBe("awaiting_approval");
    await h.post(`/api/approvals/${write.id}`, { decision: "approve" });
    await second;
    expect((await cardRun(analyze, 1)).status).toBe("running");
    fake.succeed();
    await h.settledRun(1);
  });

  test("an answered or unknown request can't be answered again", async () => {
    const [analyze] = await setUp();
    const { fake, decision, approval } = await askToPush(analyze);
    expect((await h.post(`/api/approvals/${approval.id}`, { decision: "maybe" })).status).toBe(400);
    await h.post(`/api/approvals/${approval.id}`, { decision: "approve" });
    await decision;

    const again = await h.post(`/api/approvals/${approval.id}`, { decision: "deny" });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("That request has already been answered.");
    expect((await h.post("/api/approvals/999", { decision: "deny" })).status).toBe(404);
    fake.succeed();
    await h.settledRun(1);
  });

  test("a Run that ends while awaiting approval stays ended, and its unanswered requests are denied", async () => {
    const [analyze] = await setUp();
    const { fake, decision, approval } = await askToPush(analyze);
    fake.exit("Claude exited with code 1.");
    expect(await h.settledRun(1)).toMatchObject({ status: "failed" });

    expect(await decision).toEqual({ behavior: "deny", message: "The user denied this tool call." });
    expect(await cardRun(analyze, 1)).toMatchObject({ status: "failed", approvals: [] });
    expect((await h.post(`/api/approvals/${approval.id}`, { decision: "approve" })).status).toBe(409);
  });

  test("a Run awaiting approval keeps its slot under the Run Limit", async () => {
    const [analyze] = await setUp();
    await h.configure(["Web"], { runLimit: 1 });
    const { fake, approval } = await askToPush(analyze);

    await move(2, analyze);
    expect((await bucket(analyze)).workItems.find((w: any) => w.id === 2).run.status).toBe("queued");
    await h.post(`/api/approvals/${approval.id}`, { decision: "approve" });
    fake.succeed();
    await h.settledRun(1);
    (await h.claude.nextRun()).succeed();
    expect(await h.settledRun(2)).toMatchObject({ status: "finished" });
  });

  test("a Run that was awaiting approval when the orchestrator stopped is interrupted", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const [analyze] = await setUp({ dbPath });
    const { approval } = await askToPush(analyze);
    await h.close();

    h = await createHarness({ dbPath });
    expect(await cardRun(analyze, 1)).toMatchObject({ status: "interrupted", approvals: [] });
    expect((await h.post(`/api/approvals/${approval.id}`, { decision: "approve" })).body.error).toBe(
      "That Run is no longer waiting for an answer.",
    );
  });
});

describe("AskUserQuestion and ExitPlanMode", () => {
  test("are left out of the tools a Run is allowed, even when on the Allowlist, so Claude always asks", async () => {
    const [analyze] = await setUp();
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", "AskUserQuestion", "ExitPlanMode"] });
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    expect(fake.spec.allowedTools).toEqual(["Read"]);

    // AskUserQuestion makes a Question instead of an Approval (see questions.test.ts).
    const decision = fake.ask("ExitPlanMode", { plan: "Do it." });
    expect(await pendingApproval(analyze)).toMatchObject({ toolName: "ExitPlanMode", pattern: "ExitPlanMode", decision: null });
    expect((await cardRun(analyze, 1)).status).toBe("awaiting_approval");
    fake.exit("Claude exited with code 1.");
    await decision;
    await h.settledRun(1);
  });

  test("Approve lets the call go ahead without adding it to the Allowlist", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();

    const decision = fake.ask("ExitPlanMode", { plan: "Do it." });
    const approval = await pendingApproval(analyze, "ExitPlanMode");
    expect((await h.post(`/api/approvals/${approval.id}`, { decision: "approve" })).status).toBe(200);
    expect(await decision).toEqual({ behavior: "allow" });
    expect((await bucket(analyze)).allowlist).toEqual(BASELINE);
    fake.succeed();
    await h.settledRun(1);
  });

  test("are taken off every Bucket's Allowlist by upgrading", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const [analyze] = await setUp({ dbPath });
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", "AskUserQuestion", "Edit", "ExitPlanMode"] });
    await h.close();
    // What an earlier Approve could leave behind, then the migration that removes it, as upgrading runs it.
    const old = openDatabase(dbPath);
    old.exec(MIGRATIONS.find(m => m.includes("'AskUserQuestion'"))!);
    old.close();

    h = await createHarness({ dbPath });
    expect((await bucket(analyze)).allowlist).toEqual(["Read", "Edit"]);
  });
});
