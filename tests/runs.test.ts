import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/** ADO project Web with repo web-app bound to a real clone, a Pipeline with Buckets Analyze → Implement → Review, and Work Items. */
async function setUp(opts: { dbPath?: string } = {}) {
  h = await createHarness(opts);
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login page: SSO & MFA!", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
    { id: 3, title: "Password reset", type: "Bug", state: "Active", project: "Web" },
  );
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const worktreeRoot = join(scratch.root, "worktrees");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath: clone, baseBranch: "main", worktreeRoot });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const buckets: number[] = [];
  for (const name of ["Analyze", "Implement", "Review"]) {
    buckets.push((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name, prompt: `${name} {workItem} carefully.` })).body.id);
    await h.review(buckets.at(-1)!);
  }
  return { clone, worktreeRoot, buckets: buckets as [number, number, number] };
}

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const runs = async (workItemId: number) => (await h.get(`/api/work-items/${workItemId}/runs`)).body.runs;

describe("A Run's input", () => {
  test("opens with the Prompt and ends once Claude reports its first result, so Claude exits and the Run finishes", async () => {
    const { buckets } = await setUp();
    h.claude.hold();
    await move(1, buckets[0]);
    const run = await h.claude.nextRun();
    let ended = false;
    void run.inputEnded.then(() => (ended = true));

    expect(run.spec.prompt).toBe("Analyze https://dev.azure.com/contoso/Web/_workitems/edit/1 carefully.");
    run.say("m-1", "Looking around.");
    await Bun.sleep(50);
    expect(ended).toBe(false); // Claude is still working on the Prompt

    run.reply({ result: "Analysis done." });
    await run.inputEnded;
    expect(run.messages).toEqual([]);
    run.exit();
    await h.claude.nextRun(); // #1 moves on to Implement
    expect((await runs(1)).find((r: any) => r.bucketName === "Analyze")).toMatchObject({ status: "finished", summary: "Analysis done." });
  });
});

describe("The first Run for a Work Item", () => {
  test("creates its Work Item Folder: a worktree on a new branch from the base branch, and an artifacts folder", async () => {
    const { clone, worktreeRoot, buckets } = await setUp();
    scratch.git(clone, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "base tip");
    const baseTip = scratch.git(clone, "rev-parse", "main");

    expect((await move(1, buckets[0])).status).toBe(200);
    expect((await h.settledRun(1)).status).toBe("finished");

    const folder = join(worktreeRoot, "ado-1");
    const worktree = join(folder, "repo");
    expect(existsSync(join(folder, "artifacts"))).toBe(true);
    expect(scratch.git(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("ado/1-login-page-sso-mfa");
    expect(scratch.git(worktree, "rev-parse", "HEAD")).toBe(baseTip);
    expect(scratch.git(clone, "worktree", "list")).toContain(realpathSync(worktree));
    expect(h.claude.specs[0]!.cwd).toBe(worktree);
  });

  test("leaves later Runs to reuse the same worktree and branch, even after the base branch moves on", async () => {
    const { clone, worktreeRoot, buckets } = await setUp();
    h.claude.hold();
    await move(1, buckets[0]);
    const analyze = await h.claude.nextRun();
    const worktree = join(worktreeRoot, "ado-1", "repo");
    scratch.git(worktree, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "analysis");
    const workTip = scratch.git(worktree, "rev-parse", "HEAD");
    scratch.git(clone, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "elsewhere");
    h.ado.update(1, { title: "Renamed in ADO" });
    await h.post("/api/backlog/refresh");

    analyze.succeed(); // #1 moves on to Implement, whose Run starts
    const implement = await h.claude.nextRun();

    expect(implement.spec.cwd).toBe(worktree);
    expect(scratch.git(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("ado/1-login-page-sso-mfa");
    expect(scratch.git(worktree, "rev-parse", "HEAD")).toBe(workTip);
  });

  test("recreates the worktree on its existing branch when the folder was deleted", async () => {
    const { worktreeRoot, buckets } = await setUp();
    h.claude.hold();
    await move(1, buckets[0]);
    (await h.claude.nextRun()).exit("Claude exited with code 1."); // a failed Run leaves #1 in Analyze
    await h.settledRun(1);
    const worktree = join(worktreeRoot, "ado-1", "repo");
    scratch.git(worktree, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--allow-empty", "-m", "analysis");
    const workTip = scratch.git(worktree, "rev-parse", "HEAD");
    rmSync(join(worktreeRoot, "ado-1"), { recursive: true });

    await move(1, buckets[1]);
    (await h.claude.nextRun()).succeed();
    await h.claude.nextRun(); // the finished Run hands #1 on to Review
    expect((await runs(1))[1]).toMatchObject({ bucketName: "Implement", status: "finished" });
    expect(scratch.git(worktree, "rev-parse", "HEAD")).toBe(workTip);
    expect(existsSync(join(worktreeRoot, "ado-1", "artifacts"))).toBe(true);
  });

  test("fails with git's reason when the worktree can't be created, without starting Claude", async () => {
    const { worktreeRoot, buckets } = await setUp();
    mkdirSync(join(worktreeRoot, "ado-1", "repo"), { recursive: true });
    writeFileSync(join(worktreeRoot, "ado-1", "repo", "stray.txt"), "");

    await move(1, buckets[0]);
    const run = await h.settledRun(1);

    expect(run.status).toBe("failed");
    expect(run.summary).toBe(`${join(worktreeRoot, "ado-1", "repo")} already exists but isn't a git worktree. Move it out of the way, then Retry.`);
    expect(h.claude.specs).toEqual([]);
  });
});

describe("A Run", () => {
  test("gets the Prompt with {workItem} replaced by the Work Item URL, plus an instruction to write artifacts only to artifacts/", async () => {
    const { worktreeRoot, buckets } = await setUp();
    await move(1, buckets[0]);
    await h.settledRun(1);

    const [spec] = h.claude.specs;
    expect(spec!.prompt).toBe("Analyze https://dev.azure.com/contoso/Web/_workitems/edit/1 carefully.");
    expect(spec!.systemPrompt).toContain(`only to the folder ${join(worktreeRoot, "ado-1", "artifacts")}`);
    expect(spec!.resumeSessionId).toBeNull();
  });
});

describe("Run history", () => {
  test("each Run keeps its rendered Prompt, status, timestamps, cost, result summary and full event log", async () => {
    const { buckets } = await setUp();
    h.claude.hold();
    const before = new Date().toISOString();
    const { body } = await move(1, buckets[0]);
    const fake = await h.claude.nextRun();

    const running = (await h.get(`/api/runs/${body.runId}`)).body;
    expect(running).toMatchObject({ status: "running", endedAt: null, costUsd: null, summary: null });
    fake.succeed({ sessionId: "s-1", result: "Found 3 risks.", cost: 0.42 });
    await h.claude.nextRun(); // the finished Run has handed #1 on to Implement

    const run = (await h.get(`/api/runs/${body.runId}`)).body;
    expect(run).toMatchObject({
      id: body.runId,
      workItemId: 1,
      bucketId: buckets[0],
      pipelineName: "Features",
      bucketName: "Analyze",
      prompt: "Analyze https://dev.azure.com/contoso/Web/_workitems/edit/1 carefully.",
      status: "finished",
      costUsd: 0.42,
      summary: "Found 3 risks.",
      sessionId: "s-1",
    });
    expect(run.startedAt >= before).toBe(true);
    expect(run.endedAt >= run.startedAt).toBe(true);
    expect(run.events.map((e: { type: string }) => e.type)).toEqual(["system", "assistant", "result"]);
    expect(run.events[2]).toMatchObject({ result: "Found 3 risks.", total_cost_usd: 0.42 });
  });

  test("a Work Item lists its Runs across Buckets, oldest first", async () => {
    const { buckets } = await setUp();
    await move(1, buckets[0]); // each finished Run hands #1 on, through to Review
    await h.endedRuns(1, 3);
    await h.put(`/api/buckets/${buckets[0]}`, { name: "Plan", prompt: "Plan {workItem}." });

    const history = await runs(1);
    expect(history.map((r: any) => [r.bucketName, r.status, r.prompt])).toEqual([
      ["Analyze", "finished", "Analyze https://dev.azure.com/contoso/Web/_workitems/edit/1 carefully."],
      ["Implement", "finished", "Implement https://dev.azure.com/contoso/Web/_workitems/edit/1 carefully."],
      ["Review", "finished", "Review https://dev.azure.com/contoso/Web/_workitems/edit/1 carefully."],
    ]);
    expect(history[0]).not.toHaveProperty("events");
    expect(await runs(2)).toEqual([]);
    expect((await h.get("/api/work-items/999/runs")).status).toBe(404);
    expect((await h.get("/api/runs/999")).status).toBe(404);
  });

  test("survives a restart; a Run that was active is then interrupted, and can be retried", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const { buckets } = await setUp({ dbPath });
    h.claude.hold();
    await move(1, buckets[0]);
    (await h.claude.nextRun()).succeed();
    await h.claude.nextRun(); // #1 has moved on to Implement, whose Run is active
    await h.close();

    h = await createHarness({ dbPath });

    expect((await runs(1)).map((r: any) => [r.bucketName, r.status])).toEqual([["Analyze", "finished"], ["Implement", "interrupted"]]);
    expect((await runs(1))[1].summary).toBe("The orchestrator stopped while this Run was active. Retry to run it again.");
    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);
    expect((await h.settledRun(1)).status).toBe("finished");
  });
});

describe("Claude sessions", () => {
  test("the Run in the next Bucket resumes the session of the last Run that finished", async () => {
    const { buckets } = await setUp();
    h.claude.hold();
    await move(1, buckets[0]);
    (await h.claude.nextRun()).succeed({ sessionId: "analysis" }); // #1 moves on to Implement
    const implement = await h.claude.nextRun();
    expect(implement.spec.resumeSessionId).toBe("analysis");
    implement.emit({ type: "system", subtype: "init", session_id: "implementation" });
    implement.exit("Claude exited with code 1.");
    await h.settledRun(1);

    await h.post("/api/work-items/1/retry");
    const retry = await h.claude.nextRun();
    expect(retry.spec.resumeSessionId).toBe("analysis");
    retry.succeed({ sessionId: "implementation-2" }); // #1 moves on to Review
    expect((await h.claude.nextRun()).spec.resumeSessionId).toBe("implementation-2");
  });
});

describe("While a Run is active", () => {
  test("its events stream to clients over SSE as they arrive, then its end", async () => {
    const { buckets } = await setUp();
    h.claude.hold();
    const events = await h.events();
    const { body } = await move(1, buckets[0]);
    const fake = await h.claude.nextRun();

    expect((await events.next("run.changed")).data).toEqual({ runId: body.runId, workItemId: 1, status: "queued" });
    expect((await events.next("run.changed")).data).toEqual({ runId: body.runId, workItemId: 1, status: "running" });
    const said = { type: "assistant", message: { content: [{ type: "text", text: "Reading the code." }] } };
    fake.emit(said);
    expect((await events.next("run.event")).data).toEqual({ runId: body.runId, workItemId: 1, seq: 0, event: said, line: "Reading the code." });
    expect((await board()).pipelines[0].buckets[0].workItems[0].run).toEqual({ id: body.runId, status: "running", lastLine: "Reading the code.", approvals: [], question: null, dirty: false, dismissed: false });

    fake.succeed();
    expect((await events.next("run.changed")).data).toEqual({ runId: body.runId, workItemId: 1, status: "finished" });
    events.close();
  });

  test("moves for its Work Item are blocked, and it advances the Work Item only once it finishes", async () => {
    const { buckets } = await setUp();
    h.claude.hold();
    await move(1, buckets[0]);
    const fake = await h.claude.nextRun();

    const blocked = await move(1, buckets[1]);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe("#1 has a Run in progress in Analyze. Wait for it to end.");
    expect((await h.post("/api/work-items/1/retry")).body.error).toBe("#1 has a Run in progress in Analyze. Wait for it to end.");
    expect((await move(2, buckets[0])).status).toBe(200); // other Work Items aren't held up
    await h.claude.nextRun(); // #2's Run
    expect(await bucketOf(1)).toBe("Analyze");

    fake.succeed();
    expect((await h.claude.nextRun()).spec.prompt).toBe("Implement https://dev.azure.com/contoso/Web/_workitems/edit/1 carefully.");
    expect(await bucketOf(1)).toBe("Implement");
  });
});

describe("A failed Run", () => {
  test("leaves the Work Item in its Bucket, and Retry runs the Bucket's current Prompt", async () => {
    const { buckets } = await setUp();
    h.claude.hold();
    await move(1, buckets[0]);
    const first = await h.claude.nextRun();
    first.emit({ type: "result", subtype: "error_max_turns", is_error: true, total_cost_usd: 0.3 });
    first.exit("Claude exited with code 1."); // the reason Claude reported explains more
    const failed = await h.settledRun(1);
    expect(failed).toMatchObject({ status: "failed", summary: "Claude stopped with error_max_turns.", costUsd: 0.3 });
    expect(await bucketOf(1)).toBe("Analyze");
    expect((await board()).pipelines[0].buckets[0].workItems[0].run).toMatchObject({ status: "failed", lastLine: "Claude stopped with error_max_turns." });

    await h.put(`/api/buckets/${buckets[0]}`, { name: "Analyze", prompt: "Analyze {workItem} again, briefly." });
    await h.review(buckets[0]);
    const retried = await h.post("/api/work-items/1/retry");
    expect(retried.status).toBe(201);
    const second = await h.claude.nextRun();
    expect(second.spec.prompt).toBe("Analyze https://dev.azure.com/contoso/Web/_workitems/edit/1 again, briefly.");
    second.succeed();

    await h.claude.nextRun(); // a Retry that finishes hands #1 on, like any finished Run
    expect((await runs(1)).slice(0, 2).map((r: any) => [r.id, r.status])).toEqual([[failed.id, "failed"], [retried.body.runId, "finished"]]);
    expect(await bucketOf(1)).toBe("Implement");
  });

  test("reports Claude's exit error when it exits without a result", async () => {
    const { buckets } = await setUp();
    h.claude.hold();
    await move(1, buckets[0]);
    (await h.claude.nextRun()).exit("Claude exited with code 2: not logged in");
    expect(await h.settledRun(1)).toMatchObject({ status: "failed", summary: "Claude exited with code 2: not logged in", costUsd: null });
  });

  test("Retry is refused for a Work Item that isn't in a Pipeline", async () => {
    await setUp();
    expect((await h.post("/api/work-items/2/retry")).body.error).toBe("#2 isn't in a Pipeline.");
    expect((await h.post("/api/work-items/999/retry")).status).toBe(404);
  });
});

describe("The Run limit", () => {
  const limitRuns = (runLimit: number) => h.configure(["Web"], { runLimit });
  /** Which Work Item a started Run is for, from the URL in its Prompt. */
  const workItemOf = (fake: { spec: { prompt: string } }) => Number(/edit\/(\d+)/.exec(fake.spec.prompt)![1]);

  test("Runs above it wait, show as queued on their cards, and start when a slot frees up", async () => {
    const { buckets } = await setUp();
    await limitRuns(2);
    h.claude.hold();
    const events = await h.events();
    for (const id of [1, 2, 3]) expect((await move(id, buckets[0])).status).toBe(200);
    const first = await h.claude.nextRun();
    await h.claude.nextRun();

    expect(h.claude.specs).toHaveLength(2);
    const waiting = (await runs(3))[0];
    expect(waiting.status).toBe("queued");
    const changes = [];
    for (let i = 0; i < 5; i++) changes.push((await events.next("run.changed")).data);
    expect(changes).toMatchObject([
      { workItemId: 1, status: "queued" },
      { workItemId: 1, status: "running" },
      { workItemId: 2, status: "queued" },
      { workItemId: 2, status: "running" },
      { runId: waiting.id, workItemId: 3, status: "queued" },
    ]);
    expect((await board()).pipelines[0].buckets[0].workItems.find((w: { id: number }) => w.id === 3).run).toMatchObject({ status: "queued" });

    first.succeed();
    const third = await h.claude.nextRun();
    expect(workItemOf(third)).toBe(3);
    expect((await events.next("run.changed")).data).toMatchObject({ workItemId: 1, status: "finished" });
    expect((await events.next("run.changed")).data).toEqual({ runId: waiting.id, workItemId: 3, status: "running" });
    events.close();
  });

  test("waiting Runs start in the order they were dropped", async () => {
    const { buckets } = await setUp();
    await limitRuns(1);
    h.claude.hold();
    for (const id of [3, 1, 2]) await move(id, buckets[0]);

    const order: number[] = [];
    for (let i = 0; i < 3; i++) {
      const fake = await h.claude.nextRun();
      order.push(workItemOf(fake));
      fake.succeed();
    }
    expect(order).toEqual([3, 1, 2]);
  });

  test("a failed Run frees its slot too, and a Retry waits its turn", async () => {
    const { buckets } = await setUp();
    await limitRuns(1);
    h.claude.hold();
    await move(1, buckets[0]);
    await move(2, buckets[0]);
    (await h.claude.nextRun()).exit("Claude exited with code 1.");
    const second = await h.claude.nextRun();
    expect(workItemOf(second)).toBe(2);

    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);
    expect((await runs(1)).at(-1).status).toBe("queued");
    second.succeed();
    expect(workItemOf(await h.claude.nextRun())).toBe(1);
  });

  test("moves and Retry stay blocked for a Work Item whose Run is waiting", async () => {
    const { buckets } = await setUp();
    await limitRuns(1);
    h.claude.hold();
    await move(1, buckets[0]);
    await move(2, buckets[0]);

    const blocked = await move(2, buckets[1]);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toBe("#2 has a Run waiting in Analyze. Wait for it to end.");
    expect((await h.post("/api/work-items/2/retry")).body.error).toBe("#2 has a Run waiting in Analyze. Wait for it to end.");
  });

  test("raising the limit starts waiting Runs straight away", async () => {
    const { buckets } = await setUp();
    await limitRuns(1);
    h.claude.hold();
    await move(1, buckets[0]);
    await move(2, buckets[0]);
    await h.claude.nextRun();

    await limitRuns(2);
    expect(workItemOf(await h.claude.nextRun())).toBe(2);
  });

  test("lowering it stops nothing, but no Run starts until the running ones fall below it", async () => {
    const { buckets } = await setUp();
    await limitRuns(2);
    h.claude.hold();
    for (const id of [1, 2, 3]) await move(id, buckets[0]);
    const first = await h.claude.nextRun();
    const second = await h.claude.nextRun();

    await limitRuns(1);
    first.succeed();
    // #1 moves on to Implement, whose Run waits too.
    await pollUntil(1000, "#1 didn't move on to Implement", async () => ((await runs(1)).at(-1).bucketName === "Implement" ? { value: true } : null));
    expect((await runs(1)).at(-1).status).toBe("queued");
    expect((await runs(3))[0].status).toBe("queued");
    second.succeed();
    expect(workItemOf(await h.claude.nextRun())).toBe(3);
  });

  test("after a restart, the Run that was running is interrupted and waiting Runs start", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const { buckets } = await setUp({ dbPath });
    await limitRuns(1);
    h.claude.hold();
    await move(1, buckets[0]);
    await move(2, buckets[0]);
    await h.claude.nextRun();
    await h.close();

    h = await createHarness({ dbPath });

    expect((await runs(1))[0].status).toBe("interrupted");
    expect((await h.settledRun(2)).status).toBe("finished");
    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);
    expect((await h.settledRun(1)).status).toBe("finished");
  });
});

const board = async () => (await h.get("/api/board")).body;

/** The name of the Bucket holding the Work Item. */
async function bucketOf(workItemId: number) {
  for (const p of (await board()).pipelines) for (const b of p.buckets) if (b.workItems.some((w: { id: number }) => w.id === workItemId)) return b.name;
  return null;
}
