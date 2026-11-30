import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import type { FakeRun } from "./support/fake-claude.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/**
 * ADO project Web with repo web-app bound to a real clone, a Pipeline with Prompt Bucket Analyze → Status Bucket Closed,
 * and Work Items 1 and 2 in the Backlog; the clone's remote is a local bare repo. Claude is held, so every Run waits for the test.
 */
async function setUp({ postResult = false, runLimit = 10, onDisk = false } = {}) {
  scratch = createScratch();
  h = await createHarness({ dbPath: onDisk ? boardFile() : undefined });
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
  );
  await h.configure(["Web"], { runLimit });
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
  scratch.git(clone, "config", `url.${scratch.bare("remote.git")}.insteadOf`, "https://dev.azure.com/contoso/Web/_git/web-app"); // never the network
  const binding = await h.post("/api/repo-bindings", {
    project: "Web",
    repo: "web-app",
    localPath: clone,
    baseBranch: "main",
    worktreeRoot: join(scratch.root, "worktrees"),
  });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const analyze = (await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}.", postResult })).body.id;
  await h.review(analyze);
  await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Closed", state: "Closed" });
  h.claude.hold();
  return analyze as number;
}

/** Moves Work Item 1 into Analyze and takes its Run. */
async function startRun(analyze: number) {
  const { runId } = (await move(1, analyze)).body;
  return { runId: runId as number, fake: await h.claude.nextRun() };
}

/** Where the board keeps its database when it's set up `onDisk`, so a restart can reopen it. */
const boardFile = () => join(scratch.root, "board.sqlite");
const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const nudge = (text: string, workItemId = 1, timing = "next") => h.post(`/api/work-items/${workItemId}/nudges`, { text, timing });
const nudgeNow = (text: string) => nudge(text, 1, "now");
/** Why the Work Item is in the Inbox, or null when it isn't. */
const inboxOf = async (workItemId: number) =>
  (await h.get("/api/board")).body.pipelines.flatMap((p: any) => p.buckets).flatMap((b: any) => b.workItems).find((w: any) => w.id === workItemId)?.inbox ?? null;
const run = async (runId: number) => (await h.get(`/api/runs/${runId}`)).body;
/** The Run, once it has stored `count` events. */
const withEvents = (runId: number, count: number) =>
  pollUntil(1000, `Run ${runId} didn't store ${count} events`, async () => {
    const r = await run(runId);
    return r.events.length >= count ? { value: r } : null;
  });
/** The Run's Nudges, once they're all in `state`. */
const nudgesIn = (runId: number, state: string) =>
  pollUntil(1000, `Run ${runId}'s Nudges aren't all ${state}`, async () => {
    const { nudges } = await run(runId);
    return nudges.length && nudges.every((n: any) => n.state === state) ? { value: nudges } : null;
  });

describe("A Next Nudge", () => {
  test("waits while a tool call is under way, and is heard once its result arrives", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.say("m-1", "Running the tests.");
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 2);

    const sent = await nudge("Run only tests/a.test.ts.");
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ runId, text: "Run only tests/a.test.ts.", timing: "next", state: "waiting", afterSeq: 1 });
    expect(typeof sent.body.sentAt).toBe("string");
    await Bun.sleep(30);
    expect(fake.messages).toEqual([]);
    expect((await run(runId)).nudges).toEqual([sent.body]);

    fake.returned("t-1");
    expect(await fake.nextMessage()).toEqual({ text: "Run only tests/a.test.ts.", timing: "next" });
    expect(await nudgesIn(runId, "heard")).toEqual([{ ...sent.body, state: "heard" }]);
  });

  test("is heard straight away when no tool call is under way", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.say("m-1", "Thinking.");
    await withEvents(runId, 1);

    await nudge("Prefer the v2 endpoint.");
    expect(await fake.nextMessage()).toEqual({ text: "Prefer the v2 endpoint.", timing: "next" });
    await nudgesIn(runId, "heard");
  });

  test("several are heard in the order sent, once every call under way has returned", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Read", { file_path: "/repo/a.ts" });
    fake.call("t-2", "Read", { file_path: "/repo/b.ts" });
    await withEvents(runId, 2);
    await nudge("First.");
    await nudge("Second.");

    fake.returned("t-1");
    await withEvents(runId, 3);
    await Bun.sleep(30);
    expect(fake.messages).toEqual([]); // t-2 is still under way
    fake.returned("t-2");
    expect(await fake.nextMessage()).toEqual({ text: "First.", timing: "next" });
    expect(await fake.nextMessage()).toEqual({ text: "Second.", timing: "next" });
    expect((await nudgesIn(runId, "heard")).map((n: any) => n.text)).toEqual(["First.", "Second."]);
  });

  test("waiting when Claude reports a result is heard, and the Run finishes only after Claude replies to it", async () => {
    const analyze = await setUp({ postResult: true });
    const { runId, fake } = await startRun(analyze);
    let ended = false;
    void fake.inputEnded.then(() => (ended = true));
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);
    await nudge("Also check the logout page.");

    fake.reply({ result: "Login analysed.", cost: 0.25, usage: { input_tokens: 100, output_tokens: 10 } });
    expect(await fake.nextMessage()).toEqual({ text: "Also check the logout page.", timing: "next" });
    await Bun.sleep(30);
    expect(ended).toBe(false);
    expect((await run(runId)).status).toBe("running");

    fake.reply({ result: "Login and logout analysed.", cost: 0.75, usage: { input_tokens: 200, output_tokens: 20 } });
    await fake.inputEnded;
    fake.exit();
    const finished = await h.settledRun(1);
    expect(finished).toMatchObject({ status: "finished", summary: "Login and logout analysed.", costUsd: 0.75 });
    expect(finished.tokens).toEqual({ input: 300, output: 30, cacheRead: 0, cacheWrite: 0, total: 330 });
    await h.arrivesIn(1, "Closed");
    await pollUntil(1000, "no comment posted", async () => (h.ado.comments.length ? { value: true } : null));
    expect(h.ado.comments.map(c => c.markdown)).toEqual(["**Claude Code · Features › Analyze**\n\nLogin and logout analysed."]);
  });

  test("waiting when Claude asks for an Approval is heard after the user answers and the call returns", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Bash", { command: "git push" });
    await withEvents(runId, 1);
    await nudge("Push to the feature branch only.");
    const decision = fake.ask("Bash", { command: "git push" });
    const { approvals } = await pollUntil(1000, "no Approval", async () => {
      const r = await run(runId);
      return r.status === "awaiting_approval" ? { value: r } : null;
    });

    await h.post(`/api/approvals/${approvals[0].id}`, { decision: "deny" });
    await decision;
    await Bun.sleep(30);
    expect(fake.messages).toEqual([]);
    fake.returned("t-1", "The user denied this tool call.");
    expect(await fake.nextMessage()).toEqual({ text: "Push to the feature branch only.", timing: "next" });
  });

  test("changes are published, so open Transcripts update live", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);
    const events = await h.events();

    const { body: sent } = await nudge("Hurry up.");
    expect((await events.next("nudge.changed")).data).toEqual({ runId, workItemId: 1, nudge: sent });
    fake.returned("t-1");
    expect((await events.next("nudge.changed")).data).toEqual({ runId, workItemId: 1, nudge: { ...sent, state: "heard" } });
    events.close();
  });
});

describe("A Now Nudge", () => {
  test("is heard straight away, even while a tool call is under way, and the Run carries on", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);

    const sent = await nudgeNow("Stop, wrong module.");
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ runId, text: "Stop, wrong module.", timing: "now", state: "heard", afterSeq: 0 });
    expect(await fake.nextMessage()).toEqual({ text: "Stop, wrong module.", timing: "now" });
    expect((await run(runId)).status).toBe("running");
  });

  test("cuts the turn short, and the Run finishes with Claude's reply to it", async () => {
    const { runId, fake } = await startRun(await setUp());
    let ended = false;
    void fake.inputEnded.then(() => (ended = true));
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);
    await nudgeNow("Run only tests/a.test.ts.");
    await fake.nextMessage();

    interrupted(fake, "t-1");
    await withEvents(runId, 4);
    await Bun.sleep(30);
    expect(ended).toBe(false);
    expect((await run(runId)).status).toBe("running");

    fake.reply({ result: "Ran tests/a.test.ts.", cost: 0.5 });
    await fake.inputEnded;
    fake.exit();
    expect(await h.settledRun(1)).toMatchObject({ status: "finished", summary: "Ran tests/a.test.ts.", costUsd: 0.5 });
  });

  test("abandons an Approval Claude asks for as it lands, which leaves the Inbox", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Bash", { command: "git push" });
    await withEvents(runId, 1);
    await nudgeNow("Don't push.");
    await fake.nextMessage();

    expect(await fake.ask("Bash", { command: "git push" })).toMatchObject({ behavior: "deny" });
    const r = await run(runId);
    expect(r.status).toBe("running");
    expect(r.approvals).toMatchObject([{ toolName: "Bash", decision: "abandoned" }]);
    expect(await inboxOf(1)).toBeNull();
    interrupted(fake, "t-1");
    fake.succeed();
    await h.settledRun(1);
  });

  test("landing as Claude's turn ends, keeps the Run going until Claude replies to it", async () => {
    const { runId, fake } = await startRun(await setUp());
    let ended = false;
    void fake.inputEnded.then(() => (ended = true));
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);
    await nudgeNow("Also run the linter.");
    await fake.nextMessage();

    fake.returned("t-1");
    fake.reply({ result: "Tests pass." }); // the turn ended before the interrupt landed
    await withEvents(runId, 5);
    await Bun.sleep(30);
    expect(ended).toBe(false);
    fake.reply({ result: "Tests and linter pass." });
    await fake.inputEnded;
    fake.exit();
    expect(await h.settledRun(1)).toMatchObject({ status: "finished", summary: "Tests and linter pass." });
  });

  test("once the turn it cut short has ended, Approvals go to the user again", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);
    await nudgeNow("Stop.");
    await nudgeNow("Push instead.");
    await fake.nextMessage();
    await fake.nextMessage();
    interrupted(fake, "t-1"); // Claude hears both in its next turn
    await withEvents(runId, 4);

    void fake.ask("Bash", { command: "git push" });
    await pollUntil(1000, "no Approval", async () => ((await run(runId)).status === "awaiting_approval" ? { value: true } : null));
  });
});

/** What Claude says when an interrupt cuts its turn short: each call under way is rejected, and the turn ends in error. */
function interrupted(fake: FakeRun, ...calls: string[]) {
  for (const id of calls) fake.returned(id, "The user doesn't want to proceed with this tool use. The tool use was rejected.");
  fake.emit(
    { type: "user", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] }, parent_tool_use_id: null },
    { type: "result", subtype: "error_during_execution", is_error: true, total_cost_usd: 0.2, errors: [] },
  );
}

describe("Sending a Nudge", () => {
  test("is refused unless the Work Item's latest Run is running", async () => {
    const analyze = await setUp({ runLimit: 1 });
    await move(2, analyze);
    const other = await h.claude.nextRun();
    await move(1, analyze); // waits for a free slot
    expect(await nudge("Hi.")).toEqual({ status: 409, body: { error: "#1's Run is waiting for a free slot, so it can't be Nudged yet." } });

    other.ask("Bash", { command: "git push" });
    await pollUntil(1000, "#2 isn't awaiting approval", async () =>
      (await h.get("/api/work-items/2/runs")).body.runs[0].status === "awaiting_approval" ? { value: true } : null,
    );
    expect(await nudge("Hi.", 2)).toEqual({ status: 409, body: { error: "#2's Run is awaiting approval. Answer it first." } });

    other.succeed();
    await h.settledRun(2);
    expect(await nudge("Hi.", 2)).toEqual({ status: 409, body: { error: "#2 has no Run in progress." } });
  });

  test("is refused for a Run awaiting an answer", async () => {
    const { runId, fake } = await startRun(await setUp());
    void fake.ask("AskUserQuestion", { questions: [{ question: "Which page?", header: "Page", options: [{ label: "Login" }, { label: "Logout" }] }] });
    await pollUntil(1000, "no Question", async () => ((await run(runId)).status === "awaiting_answer" ? { value: true } : null));
    expect(await nudge("Hi.")).toEqual({ status: 409, body: { error: "#1's Run is awaiting an answer. Answer it first." } });
  });

  test("is refused once Claude has reported its last result, while it exits", async () => {
    const { fake } = await startRun(await setUp());
    fake.reply();
    await fake.inputEnded;
    expect(await nudge("Hi.")).toEqual({ status: 409, body: { error: "#1's Run is finishing, so it can't be Nudged." } });
    fake.exit();
  });

  test("is refused once the Run is asked to stop, while Claude exits", async () => {
    const { fake } = await startRun(await setUp());
    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    expect(await nudge("Hi.")).toEqual({ status: 409, body: { error: "#1's Run is stopping, so it can't be Nudged." } });
    fake.exit("Claude exited with code 130.");
  });

  test("is refused with an empty text, for a Work Item not in a Pipeline, and for one that doesn't exist", async () => {
    const { fake } = await startRun(await setUp());
    expect(await nudge("   ")).toEqual({ status: 400, body: { error: "Write what to tell Claude." } });
    expect(await h.post("/api/work-items/1/nudges", { text: "Hi.", timing: "soon" })).toEqual({ status: 400, body: { error: "Send it Next or Now." } });
    expect(await nudge("Hi.", 2)).toEqual({ status: 409, body: { error: "#2 isn't in a Pipeline." } });
    expect((await nudge("Hi.", 99)).status).toBe(404);
    fake.succeed();
  });
});

describe("A Nudge still waiting when its Run ends without finishing", () => {
  /** Starts a Run with a tool call under way and a Nudge waiting behind it. */
  async function withWaitingNudge(analyze: number) {
    const started = await startRun(analyze);
    started.fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(started.runId, 1);
    const { body: sent } = await nudge("Run only tests/a.test.ts.");
    return { ...started, sent };
  }

  /** Stops Work Item 1's Run, and Claude exits. */
  async function stopRun(fake: FakeRun) {
    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    fake.exit("Claude exited with code 130.");
  }

  test("is not heard once the Run is Stopped", async () => {
    const { runId, fake, sent } = await withWaitingNudge(await setUp());
    await stopRun(fake);
    expect(await h.settledRun(1)).toMatchObject({ status: "stopped" });
    expect((await run(runId)).nudges).toEqual([{ ...sent, state: "not_heard" }]);
    expect(fake.messages).toEqual([]);
    expect(await h.post(`/api/work-items/1/nudges/${sent.id}/withdraw`)).toEqual({
      status: 409,
      body: { error: "#1's Nudge wasn't heard before its Run ended, so it can't be withdrawn." },
    });
  });

  test("is not heard when its call returns while the Run is stopping", async () => {
    const { runId, fake, sent } = await withWaitingNudge(await setUp());
    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    fake.returned("t-1");
    await withEvents(runId, 2);
    fake.exit("Claude exited with code 130.");
    await h.settledRun(1);
    expect(fake.messages).toEqual([]);
    expect((await run(runId)).nudges).toEqual([{ ...sent, state: "not_heard" }]);
  });

  test("being not heard is published, so open Transcripts update live", async () => {
    const { runId, fake, sent } = await withWaitingNudge(await setUp());
    const events = await h.events();
    await stopRun(fake);
    expect((await events.next("nudge.changed")).data).toEqual({ runId, workItemId: 1, nudge: { ...sent, state: "not_heard" } });
    events.close();
  });

  test("isn't sent again by Retry, whose Run starts from the Prompt alone", async () => {
    const { fake } = await withWaitingNudge(await setUp());
    await stopRun(fake);
    await h.settledRun(1);

    const { runId } = (await h.post("/api/work-items/1/retry")).body;
    const retried = await h.claude.nextRun();
    expect(retried.spec.prompt).toBe(fake.spec.prompt);
    retried.say("m-1", "Analysing.");
    await withEvents(runId, 1);
    await Bun.sleep(30);
    expect(retried.messages).toEqual([]);
    expect((await run(runId)).nudges).toEqual([]);
    retried.succeed();
  });

  test("goes with its Run on Clean Up", async () => {
    const { runId, fake } = await withWaitingNudge(await setUp());
    fake.exit("Claude exited with code 1.");
    await h.settledRun(1);

    expect((await h.post("/api/work-items/1/clean-up")).status).toBe(200);
    expect((await h.get(`/api/runs/${runId}`)).status).toBe(404);
  });

  test("is not heard once the Run fails", async () => {
    const { runId, fake, sent } = await withWaitingNudge(await setUp());
    fake.exit("Claude exited with code 1.");
    expect(await h.settledRun(1)).toMatchObject({ status: "failed" });
    expect((await run(runId)).nudges).toEqual([{ ...sent, state: "not_heard" }]);
  });

  test("is not heard once the Run is found interrupted when the orchestrator restarts", async () => {
    const { runId, sent } = await withWaitingNudge(await setUp({ onDisk: true }));
    await h.close();

    h = await createHarness({ dbPath: boardFile() });
    expect(await run(runId)).toMatchObject({ status: "interrupted", nudges: [{ ...sent, state: "not_heard" }] });
  });
});

describe("Withdrawing a Nudge", () => {
  const withdraw = (nudgeId: number, workItemId = 1) => h.post(`/api/work-items/${workItemId}/nudges/${nudgeId}/withdraw`);

  test("while it's waiting means Claude never hears it, and the Run finishes on its next result", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);
    const { body: sent } = await nudge("Also check the logout page.");

    const withdrawn = await withdraw(sent.id);
    expect(withdrawn).toEqual({ status: 200, body: { ...sent, state: "withdrawn" } });
    fake.returned("t-1");
    fake.reply({ result: "Login analysed." });
    await fake.inputEnded;
    fake.exit();
    expect(await h.settledRun(1)).toMatchObject({ status: "finished", summary: "Login analysed." });
    expect(fake.messages).toEqual([]);
    expect((await run(runId)).nudges).toEqual([withdrawn.body]);
  });

  test("is refused once Claude has heard it, once it's withdrawn, and for another Work Item's Nudge", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.say("m-1", "Thinking.");
    await withEvents(runId, 1);
    const { body: heard } = await nudge("Prefer the v2 endpoint.");
    await fake.nextMessage();
    expect(await withdraw(heard.id)).toEqual({ status: 409, body: { error: `#1's Nudge has already been heard by Claude, so it can't be withdrawn.` } });

    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 2);
    const { body: waiting } = await nudge("Hurry up.");
    expect((await withdraw(waiting.id)).status).toBe(200);
    expect(await withdraw(waiting.id)).toEqual({ status: 409, body: { error: "#1's Nudge is already withdrawn." } });
    expect(await withdraw(waiting.id, 2)).toEqual({ status: 404, body: { error: "#2 has no Nudge " + waiting.id + "." } });
    expect((await withdraw(waiting.id, 99)).status).toBe(404);
    expect((await run(runId)).nudges.map((n: any) => n.state)).toEqual(["heard", "withdrawn"]);
    fake.succeed();
  });

  test("is published, so open Transcripts update live", async () => {
    const { runId, fake } = await startRun(await setUp());
    fake.call("t-1", "Bash", { command: "bun test" });
    await withEvents(runId, 1);
    const { body: sent } = await nudge("Hurry up.");
    const events = await h.events();

    await withdraw(sent.id);
    expect((await events.next("nudge.changed")).data).toEqual({ runId, workItemId: 1, nudge: { ...sent, state: "withdrawn" } });
    events.close();
    fake.succeed();
  });
});
