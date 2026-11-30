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

// A minute lasts this long, so a Chime Interval of 1 chimes every 80ms.
const MINUTE_MS = 80;

/** AskUserQuestion's input: one single-select question. */
const ASKED = {
  questions: [
    {
      question: "Which database should we use?",
      header: "Database",
      multiSelect: false,
      options: [
        { label: "SQLite", description: "One file, no server." },
        { label: "Postgres", description: "A server we already run." },
      ],
    },
  ],
};

/**
 * ADO project Web with repo web-app bound to a real clone, a Pipeline whose Prompt Bucket Analyze holds its Runs for the
 * test to drive, and Work Items 1 and 2. A minute lasts `minuteMs`, so the Chime Interval can pass within a test.
 */
async function setUp({ minuteMs, chimeUnavailable }: { minuteMs?: number; chimeUnavailable?: boolean } = {}) {
  h = await createHarness({ minuteMs, chimeUnavailable });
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
  const [analyze] = await h.addBuckets(pipelineId, ["Analyze", "=Closed"]);
  h.claude.hold();
  return analyze!;
}

/** Moves the Work Item into the Bucket and takes its Run, for the test to drive. */
async function startRun(workItemId: number, bucketId: number) {
  expect((await h.put(`/api/work-items/${workItemId}/placement`, { bucketId })).status).toBe(200);
  return h.claude.nextRun();
}

/** Waits until the Chime has played `count` times in all. */
const chimed = (count: number, timeoutMs = 1000) =>
  pollUntil(timeoutMs, `the Chime didn't play ${count} times (it played ${h.chime.plays})`, async () =>
    h.chime.plays >= count ? { value: h.chime.plays } : null,
  );

describe("Chime", () => {
  test("a Question chimes as soon as it's asked", async () => {
    const analyze = await setUp();
    const run = await startRun(1, analyze);
    void run.ask("AskUserQuestion", ASKED);
    expect(await chimed(1)).toBe(1);
  });

  test("an Approval chimes as soon as it's asked for", async () => {
    const analyze = await setUp();
    const run = await startRun(1, analyze);
    void run.ask("Bash", { command: "rm -rf build" });
    expect(await chimed(1)).toBe(1);
  });

  test("it chimes again every Chime Interval while anything is pending, once for all of them", async () => {
    const analyze = await setUp({ minuteMs: MINUTE_MS });
    await h.configure(["Web"], { chimeInterval: 1 });
    const [first, second] = [await startRun(1, analyze), await startRun(2, analyze)];
    void first.ask("AskUserQuestion", ASKED);
    void second.ask("Bash", { command: "rm -rf build" });
    await chimed(2);
    await chimed(3);
    await Bun.sleep(MINUTE_MS / 4);
    expect(h.chime.plays).toBe(3); // not 4: the interval chimes once for both
    await chimed(4);
  });

  test("a new Question or Approval chimes straight away and starts the interval over", async () => {
    const analyze = await setUp({ minuteMs: MINUTE_MS });
    await h.configure(["Web"], { chimeInterval: 1 });
    const [first, second] = [await startRun(1, analyze), await startRun(2, analyze)];
    void first.ask("AskUserQuestion", ASKED);
    await Bun.sleep((MINUTE_MS * 3) / 4);
    void second.ask("Bash", { command: "rm -rf build" });
    expect(h.chime.plays).toBe(2);
    await Bun.sleep(MINUTE_MS / 2); // past when the first's interval would have chimed
    expect(h.chime.plays).toBe(2);
    await chimed(3);
  });

  test("a Chime Interval changed while a Question is pending takes effect straight away", async () => {
    const analyze = await setUp({ minuteMs: MINUTE_MS });
    await h.configure(["Web"], { chimeInterval: 60 });
    void (await startRun(1, analyze)).ask("AskUserQuestion", ASKED);
    await chimed(1);
    await h.configure(["Web"], { chimeInterval: 1 });
    await chimed(2, MINUTE_MS * 5);
  });

  test("turned off in Settings, it never chimes", async () => {
    const analyze = await setUp({ minuteMs: MINUTE_MS });
    await h.configure(["Web"], { chime: false, chimeInterval: 1 });
    void (await startRun(1, analyze)).ask("AskUserQuestion", ASKED);
    await Bun.sleep(MINUTE_MS * 3);
    expect(h.chime.plays).toBe(0);
  });

  test("turned off while a Question is pending, it stops repeating", async () => {
    const analyze = await setUp({ minuteMs: MINUTE_MS });
    await h.configure(["Web"], { chimeInterval: 1 });
    void (await startRun(1, analyze)).ask("AskUserQuestion", ASKED);
    await chimed(1);
    await h.configure(["Web"], { chime: false, chimeInterval: 1 });
    const after = h.chime.plays;
    await Bun.sleep(MINUTE_MS * 3);
    expect(h.chime.plays).toBe(after);
  });

  test("the board says whether this machine can play the Chime", async () => {
    h = await createHarness();
    expect(await h.get("/api/chime")).toEqual({ status: 200, body: { available: true } });
  });

  test("on a machine that can't play sound, the board says so and a Question goes on without a Chime", async () => {
    const analyze = await setUp({ chimeUnavailable: true });
    expect(await h.get("/api/chime")).toEqual({ status: 200, body: { available: false } });
    void (await startRun(1, analyze)).ask("AskUserQuestion", ASKED);
    expect((await h.get("/api/board")).body.questions).toHaveLength(1);
    expect(h.chime.plays).toBe(0);
  });

  test("it stops once every Question and Approval is answered, skipped or denied", async () => {
    const analyze = await setUp({ minuteMs: MINUTE_MS });
    await h.configure(["Web"], { chimeInterval: 1 });
    const [first, second] = [await startRun(1, analyze), await startRun(2, analyze)];
    void first.ask("AskUserQuestion", ASKED);
    void second.ask("Bash", { command: "rm -rf build" });
    await chimed(2);
    const board = (await h.get("/api/board")).body;
    const approval = board.pipelines[0].buckets.flatMap((b: any) => b.workItems).find((w: any) => w.id === 2).run.approvals[0];
    expect((await h.post(`/api/questions/${board.questions[0].id}/skip`, {})).status).toBe(200);
    await chimed(3); // the Approval is still pending
    expect((await h.post(`/api/approvals/${approval.id}`, { decision: "deny" })).status).toBe(200);
    const after = h.chime.plays;
    await Bun.sleep(MINUTE_MS * 3);
    expect(h.chime.plays).toBe(after);
  });

  test("it stops once the Run waiting on the user is Stopped", async () => {
    const analyze = await setUp({ minuteMs: MINUTE_MS });
    await h.configure(["Web"], { chimeInterval: 1 });
    const run = await startRun(1, analyze);
    void run.ask("AskUserQuestion", ASKED);
    await chimed(1);
    expect((await h.post("/api/work-items/1/stop")).status).toBe(202);
    run.exit();
    await h.settledRun(1);
    const after = h.chime.plays;
    await Bun.sleep(MINUTE_MS * 3);
    expect(h.chime.plays).toBe(after);
  });
});
