import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/** Work Items #1 and #2 and a Pipeline Analyze → Implement on a real clone, with the Run Limit at `runLimit` and Claude held. */
async function setUp({ runLimit = 10 } = {}) {
  h = await createHarness();
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
  );
  await h.configure(["Web"], { runLimit });
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", {
    project: "Web",
    repo: "web-app",
    localPath: clone,
    baseBranch: "main",
    worktreeRoot: join(scratch.root, "worktrees"),
  });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const buckets: number[] = [];
  for (const name of ["Analyze", "Implement"]) {
    buckets.push((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name, prompt: `${name} {workItem}.` })).body.id);
    await h.review(buckets.at(-1)!);
  }
  h.claude.hold();
  return { buckets: buckets as [number, number] };
}

type Run = { id: number; status: string; startedAt: string; endedAt: string | null };

const runsOf = async (workItemId: number) => (await h.get(`/api/work-items/${workItemId}/runs`)).body as { runs: Run[]; totals: any };

const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheWrite,
});

const ms = (run: Run) => Date.parse(run.endedAt!) - Date.parse(run.startedAt);

/** Waits up to a second for the Work Item's total tokens to reach `total`. */
const tokensReach = (workItemId: number, total: number) =>
  pollUntil(1000, `#${workItemId}'s totals didn't reach ${total} tokens`, async () =>
    (await runsOf(workItemId)).totals?.tokens.total === total ? { value: true } : null,
  );

describe("A Work Item's totals", () => {
  test("are null before any Run has started", async () => {
    await setUp();
    expect(await runsOf(1)).toEqual({ runs: [], totals: null });
  });

  test("sum the durations, tokens and costs of failed, stopped, retried and finished Runs", async () => {
    const { buckets } = await setUp();
    await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });

    const failed = await h.claude.nextRun();
    failed.say("msg-1", "Reading.", usage(10, 5, 100, 20));
    failed.exit("Claude exited with code 1.");
    await h.settledRun(1);

    await h.post("/api/work-items/1/retry");
    const stopped = await h.claude.nextRun();
    stopped.say("msg-2", "Reading again.", usage(1, 2, 300, 0));
    await tokensReach(1, 135 + 303);
    await h.post("/api/work-items/1/stop");
    await stopped.stopRequested;
    stopped.exit("Claude exited with code 130.");
    await h.settledRun(1);

    await h.post("/api/work-items/1/retry");
    (await h.claude.nextRun()).succeed({ cost: 0.25, usage: usage(20, 30, 4000, 500) });
    const implement = await h.claude.nextRun(); // the finished Run handed #1 on to Implement
    implement.succeed({ cost: 1.5, usage: usage(5, 5) });
    await h.settledRun(1);

    const { runs, totals } = await runsOf(1);
    expect(runs.map(r => r.status)).toEqual(["failed", "stopped", "finished", "finished"]);
    expect(totals).toEqual({
      firstStartedAt: runs[0]!.startedAt,
      durationMs: runs.reduce((sum, r) => sum + ms(r), 0),
      tokens: { input: 36, output: 42, cacheRead: 4400, cacheWrite: 520, total: 4998 },
      costUsd: 1.75,
      runCount: 4,
    });
  });

  test("count an active Run up to now, with its live tokens", async () => {
    const { buckets } = await setUp();
    await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });
    const run = await h.claude.nextRun();
    run.say("msg-1", "Reading.", usage(10, 5));
    await tokensReach(1, 15);
    await Bun.sleep(30);

    const before = Date.now();
    const { runs, totals } = await runsOf(1);
    const after = Date.now();

    const started = Date.parse(runs[0]!.startedAt);
    expect(totals).toMatchObject({ firstStartedAt: runs[0]!.startedAt, costUsd: null, runCount: 1, tokens: { input: 10, output: 5, total: 15 } });
    expect(totals.durationMs).toBeGreaterThanOrEqual(before - started);
    expect(totals.durationMs).toBeLessThanOrEqual(after - started);
    run.succeed();
    await h.claude.nextRun();
  });

  test("leave out a Run that is waiting for a free slot", async () => {
    const { buckets } = await setUp({ runLimit: 1 });
    await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });
    const first = await h.claude.nextRun();

    await h.put("/api/work-items/2/placement", { bucketId: buckets[0] });
    expect(await runsOf(2)).toMatchObject({ runs: [{ status: "queued" }], totals: null });

    // #1 finishes and moves on to Implement, but #2's Run takes the free slot first.
    first.succeed({ cost: 0.5 });
    const second = await h.claude.nextRun();
    const { runs, totals } = await runsOf(1);
    expect(runs.map(r => r.status)).toEqual(["finished", "queued"]);
    expect(totals).toMatchObject({ firstStartedAt: runs[0]!.startedAt, durationMs: ms(runs[0]!), costUsd: 0.5, runCount: 1 });
    second.succeed();
    (await h.claude.nextRun()).succeed();
  });
});
