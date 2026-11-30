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

/** Moves the Work Item into the Bucket and takes its Run from Claude once it starts. */
async function startRun(workItemId: number, bucketId: number) {
  const { runId } = (await h.put(`/api/work-items/${workItemId}/placement`, { bucketId })).body;
  return { runId: runId as number, fake: await h.claude.nextRun() };
}

const fetchTokens = async (runId: number) => (await h.get(`/api/runs/${runId}`)).body.tokens;

/** The Run's tokens once they reach `total`, waiting up to a second. */
const tokensReach = (runId: number, total: number) =>
  pollUntil(1000, `Run ${runId} didn't reach ${total} tokens`, async () => {
    const tokens = await fetchTokens(runId);
    return tokens?.total === total ? { value: tokens } : null;
  });

const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: cacheRead,
  cache_creation_input_tokens: cacheWrite,
});

describe("A Run's tokens", () => {
  test("grow as Claude's messages arrive, and the Work Item's Runs list them too", async () => {
    const { buckets } = await setUp();
    const { runId, fake } = await startRun(1, buckets[0]);
    expect(await fetchTokens(runId)).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

    fake.say("msg-1", "Reading the code.", usage(10, 5, 1000, 200));
    expect(await tokensReach(runId, 1215)).toEqual({ input: 10, output: 5, cacheRead: 1000, cacheWrite: 200, total: 1215 });

    fake.say("msg-2", "Found it.", usage(3, 40, 1200, 0));
    expect(await tokensReach(runId, 2458)).toEqual({ input: 13, output: 45, cacheRead: 2200, cacheWrite: 200, total: 2458 });
    expect((await h.get("/api/work-items/1/runs")).body.runs[0].tokens).toEqual({ input: 13, output: 45, cacheRead: 2200, cacheWrite: 200, total: 2458 });
  });

  test("count each Claude message once, though the stream repeats it for each content block", async () => {
    const { buckets } = await setUp();
    const { runId, fake } = await startRun(1, buckets[0]);

    fake.say("msg-1", "Reading the code.", usage(10, 5));
    fake.say("msg-1", "And the tests.", usage(10, 5));
    fake.say("msg-2", "Done reading.", usage(1, 1));

    expect(await tokensReach(runId, 17)).toMatchObject({ input: 11, output: 6 });
  });

  test("settle on the totals Claude reports in its result", async () => {
    const { buckets } = await setUp();
    const { runId, fake } = await startRun(1, buckets[0]);
    fake.say("msg-1", "Reading the code.", usage(10, 5));

    fake.succeed({ usage: usage(20, 30, 4000, 500) });
    await h.claude.nextRun(); // the finished Run has handed #1 on to Implement

    expect(await fetchTokens(runId)).toEqual({ input: 20, output: 30, cacheRead: 4000, cacheWrite: 500, total: 4550 });
  });

  test("of a stopped Run keep the count it reached", async () => {
    const { buckets } = await setUp();
    const { runId, fake } = await startRun(1, buckets[0]);
    fake.say("msg-1", "Reading the code.", usage(10, 5, 100));
    await tokensReach(runId, 115);

    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    fake.exit("Claude exited with code 130.");

    expect(await h.settledRun(1)).toMatchObject({ status: "stopped", tokens: { input: 10, output: 5, cacheRead: 100, cacheWrite: 0, total: 115 } });
  });

  test("of a Run that fails without a result keep the count it reached", async () => {
    const { buckets } = await setUp();
    const { fake } = await startRun(1, buckets[0]);
    fake.say("msg-1", "Reading the code.", usage(10, 5));

    fake.exit("Claude exited with code 1.");

    expect(await h.settledRun(1)).toMatchObject({ status: "failed", tokens: { input: 10, output: 5, total: 15 } });
  });

  test("are null while a Run waits for a free slot", async () => {
    const { buckets } = await setUp({ runLimit: 1 });
    await startRun(1, buckets[0]);

    const { runId } = (await h.put("/api/work-items/2/placement", { bucketId: buckets[0] })).body;

    expect((await h.get(`/api/runs/${runId}`)).body).toMatchObject({ status: "queued", tokens: null });
    expect((await h.get("/api/work-items/2/runs")).body.runs[0].tokens).toBeNull();
  });

  test("reach the open console with the event that changed them", async () => {
    const { buckets } = await setUp();
    const { runId, fake } = await startRun(1, buckets[0]);
    const events = await h.events();

    fake.emit({ type: "system", subtype: "status" });
    expect((await events.next("run.event")).data).not.toHaveProperty("tokens");
    fake.say("msg-1", "Reading the code.", usage(10, 5));
    expect((await events.next("run.event")).data).toMatchObject({ runId, tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 } });
    fake.say("msg-1", "And the tests.", usage(10, 5));
    expect((await events.next("run.event")).data).not.toHaveProperty("tokens");
    fake.succeed({ usage: usage(12, 8) });
    const result = (await Promise.all([1, 2, 3].map(() => events.next("run.event")))).at(-1)!;
    expect(result.data).toMatchObject({ event: { type: "result" }, tokens: { input: 12, output: 8, total: 20 } });
    events.close();
  });
});
