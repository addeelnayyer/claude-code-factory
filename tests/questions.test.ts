import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BASELINE } from "../src/server/allowlist.ts";
import { transcript, type TranscriptEntry } from "../src/server/transcript.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/** AskUserQuestion's input: one single-select and one multi-select question. */
const ASKED = {
  questions: [
    {
      question: "Which database should we use?",
      header: "Database",
      multiSelect: false,
      hint: "A field the orchestrator doesn't know, which Claude gets back as it sent it.",
      options: [
        { label: "SQLite", description: "One file, no server." },
        { label: "Postgres", description: "A server we already run." },
      ],
    },
    {
      question: "Which checks should run?",
      header: "Checks",
      multiSelect: true,
      options: [
        { label: "Lint", description: "Style and obvious bugs." },
        { label: "Tests", description: "The unit tests." },
        { label: "Types", description: "tsc --noEmit." },
      ],
    },
  ],
};
const [DB, CHECKS] = ASKED.questions.map(q => q.question) as [string, string];

/**
 * ADO project Web with repo web-app bound to a real clone, a Pipeline Features with Prompt Bucket Analyze → Status Bucket
 * Closed, and Work Items 1 and 2.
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
  const [analyze] = await h.addBuckets(pipelineId, ["Analyze", "=Closed"]);
  h.claude.hold();
  return analyze!;
}

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const board = async () => (await h.get("/api/board")).body;
const cardRun = async (workItemId: number) =>
  (await board()).pipelines.flatMap((p: any) => p.buckets).flatMap((b: any) => b.workItems).find((w: any) => w.id === workItemId).run;
const answer = (id: number, answers: unknown) => h.post(`/api/questions/${id}/answer`, { answers });
const skip = (id: number, body: unknown = {}) => h.post(`/api/questions/${id}/skip`, body);

/** The board's pending Questions, once there are `count`. */
const pendingQuestions = (count: number) =>
  pollUntil(1000, `the board never had ${count} pending Questions`, async () => {
    const { questions } = await board();
    return questions.length === count ? { value: questions as any[] } : null;
  });

/** Starts a held Run for the Work Item in `bucketId` that asks ASKED, and returns it with its pending Question. */
async function ask(bucketId: number, workItemId = 1) {
  const { body } = await move(workItemId, bucketId);
  const fake = await h.claude.nextRun();
  const before = (await board()).questions.length;
  const decision = fake.ask("AskUserQuestion", ASKED);
  const question = (await pendingQuestions(before + 1)).at(-1);
  return { runId: body.runId as number, fake, decision, question };
}

describe("When Claude asks the user a Question", () => {
  test("the Run awaits an answer, with the Question on the board and no Approval", async () => {
    const analyze = await setUp();
    const events = await h.events();
    const { runId, fake, decision, question } = await ask(analyze);

    expect(question).toEqual({
      id: expect.any(Number),
      runId,
      workItem: { id: 1, type: "User Story", title: "Login" },
      pipelineName: "Features",
      bucketName: "Analyze",
      requestedAt: expect.any(String),
      questions: ASKED.questions,
    });
    expect(Date.now() - Date.parse(question.requestedAt)).toBeLessThan(5000);
    expect(await cardRun(1)).toMatchObject({ status: "awaiting_answer", approvals: [], question: { text: DB, more: 1 } });
    expect((await h.get(`/api/runs/${runId}`)).body).toMatchObject({ status: "awaiting_answer", approvals: [] });
    await events.next("run.changed"); // queued
    await events.next("run.changed"); // started
    expect((await events.next("run.changed")).data).toEqual({ runId, workItemId: 1, status: "awaiting_answer" });

    await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] });
    await decision;
    fake.succeed();
    await h.settledRun(1);
    events.close();
  });

  test("is never allowed by the Allowlist, even one listing AskUserQuestion", async () => {
    const analyze = await setUp();
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: [...BASELINE, "AskUserQuestion"] });
    const { fake, decision, question } = await ask(analyze);

    expect(question.questions).toEqual(ASKED.questions);
    await answer(question.id, { [DB]: ["Postgres"], [CHECKS]: ["Tests"] });
    await decision;
    expect((await h.get("/api/board")).body.pipelines[0].buckets[0].allowlist).toEqual([...BASELINE, "AskUserQuestion"]);
    fake.succeed();
    await h.settledRun(1);
  });

  test("Answering sends Claude the questions with the chosen labels, and the Run continues", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);

    const answered = await answer(question.id, { [DB]: ["Use DuckDB"], [CHECKS]: ["Lint", "Types"] });
    expect(answered.status).toBe(200);
    expect(await decision).toEqual({
      behavior: "allow",
      updatedInput: { questions: ASKED.questions, answers: { [DB]: "Use DuckDB", [CHECKS]: "Lint, Types" } },
    });
    expect(await cardRun(1)).toMatchObject({ status: "running", question: null });
    expect((await board()).questions).toEqual([]);
    fake.succeed();
    expect(await h.settledRun(1)).toMatchObject({ status: "finished" });
  });

  test("invalid answers are refused, and the Question stays pending", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);

    for (const answers of [
      { [DB]: ["SQLite"] }, // a question unanswered
      { [DB]: ["SQLite", "Postgres"], [CHECKS]: ["Lint"] }, // two values for a single-select question
      { [DB]: ["SQLite"], [CHECKS]: [] }, // none for a multi-select one
      { [DB]: ["  "], [CHECKS]: ["Lint"] }, // blank Other text
      { [DB]: [3], [CHECKS]: ["Lint"] }, // not text
      { [DB]: "SQLite", [CHECKS]: ["Lint"] }, // not a list
      { [DB]: ["SQLite"], [CHECKS]: ["Lint"], "What else?": ["Nothing"] }, // a question that wasn't asked
      ["SQLite", "Lint"],
    ]) {
      const refused = await answer(question.id, answers);
      expect(refused.status, JSON.stringify(answers)).toBe(400);
      expect(refused.body.error).toEqual(expect.any(String));
    }
    expect(await cardRun(1)).toMatchObject({ status: "awaiting_answer" });
    expect((await board()).questions).toHaveLength(1);

    await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] });
    await decision;
    fake.succeed();
    await h.settledRun(1);
  });

  test("a Question that's no longer pending can't be answered", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);
    await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] });
    await decision;

    const again = await answer(question.id, { [DB]: ["Postgres"], [CHECKS]: ["Lint"] });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("That Question has already been answered.");
    expect((await answer(999, { [DB]: ["SQLite"] })).status).toBe(404);
    fake.succeed();
    await h.settledRun(1);
  });

  test("a Question of one question shows its text on the card, with nothing more", async () => {
    const analyze = await setUp();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    const decision = fake.ask("AskUserQuestion", { questions: [ASKED.questions[1]] });
    const [question] = await pendingQuestions(1);

    expect(await cardRun(1)).toMatchObject({ status: "awaiting_answer", question: { text: CHECKS, more: 0 } });
    await answer(question.id, { [CHECKS]: ["Lint"] });
    await decision;
    fake.succeed();
    await h.settledRun(1);
  });

  test("pending Questions are on the board oldest first", async () => {
    const analyze = await setUp();
    const first = await ask(analyze, 1);
    const second = await ask(analyze, 2);

    expect((await board()).questions.map((q: any) => q.id)).toEqual([first.question.id, second.question.id]);
    expect((await board()).questions[1]).toMatchObject({ workItem: { id: 2, type: "Task", title: "Logout" } });
    for (const { fake, decision, question } of [first, second]) {
      await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] });
      await decision;
      fake.succeed();
    }
    await h.settledRun(1);
    await h.settledRun(2);
  });

  test("awaiting an answer wins over awaiting approval, and answering drops back to it", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);
    const push = fake.ask("Bash", { command: "git push" });
    await pollUntil(1000, "no approval requested", async () => ((await cardRun(1)).approvals.length ? { value: true } : null));
    expect((await cardRun(1)).status).toBe("awaiting_answer");

    await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] });
    await decision;
    const run = await cardRun(1);
    expect(run).toMatchObject({ status: "awaiting_approval", question: null });
    await h.post(`/api/approvals/${run.approvals[0].id}`, { decision: "deny" });
    await push;
    expect((await cardRun(1)).status).toBe("running");
    fake.succeed();
    await h.settledRun(1);
  });

  test("a Run awaiting an answer keeps its slot under the Run Limit", async () => {
    const analyze = await setUp();
    await h.configure(["Web"], { runLimit: 1 });
    const { fake, decision, question } = await ask(analyze);

    await move(2, analyze);
    expect((await cardRun(2)).status).toBe("queued");
    await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] });
    await decision;
    fake.succeed();
    await h.settledRun(1);
    (await h.claude.nextRun()).succeed();
    expect(await h.settledRun(2)).toMatchObject({ status: "finished" });
  });

  test("a Question pending when the orchestrator stopped is abandoned with its Run", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const analyze = await setUp({ dbPath });
    const { question } = await ask(analyze);
    await h.close();

    h = await createHarness({ dbPath });
    expect(await cardRun(1)).toMatchObject({ status: "interrupted" });
    expect((await board()).questions).toEqual([]);
    expect((await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] })).body.error).toBe("That Run is no longer waiting for an answer.");
  });

  test("Stop works on a Run awaiting an answer, and its Question is abandoned", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);

    expect((await h.post("/api/work-items/1/stop")).status).toBe(202);
    await fake.stopRequested;
    fake.exit("Claude exited with code 130.");
    expect(await h.settledRun(1)).toMatchObject({ status: "stopped" });
    expect(await decision).toMatchObject({ behavior: "deny" });
    expect((await board()).questions).toEqual([]);
    expect((await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] })).status).toBe(409);
  });

  test("a Run that fails while awaiting an answer abandons its Question", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);

    fake.exit("Claude crashed.");
    expect(await h.settledRun(1)).toMatchObject({ status: "failed" });
    expect(await decision).toMatchObject({ behavior: "deny" });
    expect((await board()).questions).toEqual([]);
    expect((await skip(question.id)).status).toBe(409);
  });
});

describe("Skipping a Question", () => {
  test("tells Claude the user declined with their note, and the Run continues", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);

    expect(await skip(question.id, { note: "  Don't merge, wait for QA.  " })).toEqual({ status: 200, body: {} });
    expect(await decision).toEqual({
      behavior: "deny",
      message: "The user declined to answer. Their note: Don't merge, wait for QA.\nUse your best judgement.",
    });
    expect(await cardRun(1)).toMatchObject({ status: "running" });
    expect((await board()).questions).toEqual([]);
    fake.succeed();
    expect(await h.settledRun(1)).toMatchObject({ status: "finished" });
  });

  test("without a note, still tells Claude the user declined", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);

    expect((await skip(question.id)).status).toBe(200);
    expect(await decision).toEqual({ behavior: "deny", message: "The user declined to answer.\nUse your best judgement." });
    fake.succeed();
    await h.settledRun(1);
  });

  test("a blank note counts as none, and a note that isn't text is refused", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);

    expect((await skip(question.id, { note: 3 })).status).toBe(400);
    expect((await board()).questions).toHaveLength(1);
    await skip(question.id, { note: "   " });
    expect(await decision).toEqual({ behavior: "deny", message: "The user declined to answer.\nUse your best judgement." });
    fake.succeed();
    await h.settledRun(1);
  });

  test("a Question that's no longer pending can't be skipped or answered", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);
    await skip(question.id);
    await decision;

    const again = await skip(question.id);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("That Question has already been skipped.");
    expect((await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] })).status).toBe(409);
    expect((await skip(999)).status).toBe(404);
    fake.succeed();
    await h.settledRun(1);
  });

  test("an answered Question can't be skipped", async () => {
    const analyze = await setUp();
    const { fake, decision, question } = await ask(analyze);
    await answer(question.id, { [DB]: ["SQLite"], [CHECKS]: ["Lint"] });
    await decision;

    expect(await skip(question.id)).toEqual({ status: 409, body: { error: "That Question has already been answered." } });
    fake.succeed();
    await h.settledRun(1);
  });

  test("a Skip after Stop is refused, since the Question was abandoned", async () => {
    const analyze = await setUp();
    const { fake, question } = await ask(analyze);
    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    fake.exit("Claude exited with code 130.");
    await h.settledRun(1);

    expect(await skip(question.id)).toEqual({ status: 409, body: { error: "That Run is no longer waiting for an answer." } });
  });
});

describe("A Run's Questions", () => {
  /** Claude's AskUserQuestion call, as the Run's events have it. */
  const toolUse = (input: Record<string, unknown>) => ({
    type: "assistant",
    message: { id: `m-${crypto.randomUUID()}`, content: [{ type: "tool_use", id: "t-1", name: "AskUserQuestion", input }] },
  });
  const run = async (runId: number) => (await h.get(`/api/runs/${runId}`)).body;
  /** The Run's Transcript in brief: each Question's headers with their outcomes, and each row of tool calls. */
  const entries = async (runId: number) =>
    transcript(await run(runId))
      .entries.filter(e => e.kind !== "end")
      .map((e: TranscriptEntry) =>
        e.kind === "question" ? e.questions.map(q => (q.outcome === null ? q.label : `${q.label} → ${q.outcome}`)).join("; ") : e.kind === "tools" ? `[${e.summary}]` : e.kind,
      );

  test("are in the Run's details, each with its questions and the answers the user gave", async () => {
    const analyze = await setUp();
    const { runId, fake, decision, question } = await ask(analyze);
    expect((await run(runId)).questions).toEqual([
      { id: question.id, requestedAt: question.requestedAt, questions: ASKED.questions, outcome: "pending", answers: null, note: null },
    ]);

    await answer(question.id, { [DB]: ["Use DuckDB"], [CHECKS]: ["Lint", "Types"] });
    await decision;
    fake.succeed();
    await h.settledRun(1);
    expect((await run(runId)).questions).toEqual([
      {
        id: question.id,
        requestedAt: question.requestedAt,
        questions: ASKED.questions,
        outcome: "answered",
        answers: { [DB]: "Use DuckDB", [CHECKS]: "Lint, Types" },
        note: null,
      },
    ]);
  });

  test("a Question abandoned when its Run is stopped stays in the Run's details as abandoned", async () => {
    const analyze = await setUp();
    const { runId, fake, question } = await ask(analyze);

    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    fake.exit("Claude exited with code 130.");
    await h.settledRun(1);
    expect((await run(runId)).questions).toMatchObject([{ id: question.id, outcome: "abandoned", answers: null }]);
  });

  test("a skipped Question stays in the Run's details with the user's note, and the Transcript shows the Skip", async () => {
    const analyze = await setUp();
    const { body } = await move(1, analyze);
    const fake = await h.claude.nextRun();
    fake.emit(toolUse(ASKED));
    const decision = fake.ask("AskUserQuestion", ASKED);
    const [question] = await pendingQuestions(1);

    await skip(question.id, { note: "Wait for QA." });
    await decision;
    expect((await run(body.runId)).questions).toMatchObject([{ id: question.id, outcome: "skipped", answers: null, note: "Wait for QA." }]);
    expect(await entries(body.runId)).toEqual(["Database → Skipped: Wait for QA.; Checks → Skipped: Wait for QA."]);
    fake.succeed();
    await h.settledRun(1);
  });

  test("the Transcript shows each question's header with the answer, once the Question is resolved", async () => {
    const analyze = await setUp();
    const { body } = await move(1, analyze);
    const fake = await h.claude.nextRun();
    fake.emit(toolUse(ASKED));
    const decision = fake.ask("AskUserQuestion", ASKED);
    const [question] = await pendingQuestions(1);
    expect(await entries(body.runId)).toEqual(["Database; Checks"]);

    await answer(question.id, { [DB]: ["Use DuckDB"], [CHECKS]: ["Lint", "Types"] });
    await decision;
    expect(await entries(body.runId)).toEqual(["Database → Use DuckDB; Checks → Lint, Types"]);
    fake.succeed();
    await h.settledRun(1);
  });

  test("the Transcript matches each AskUserQuestion call to its own Question, and shows an abandoned one unanswered", async () => {
    const analyze = await setUp();
    const { body } = await move(1, analyze);
    const fake = await h.claude.nextRun();
    const first = { questions: [ASKED.questions[0]] };
    const second = { questions: [ASKED.questions[1]] };
    fake.emit(toolUse({ questions: "not a list" }), toolUse(first));
    await fake.ask("AskUserQuestion", { questions: "not a list" }); // denied: makes no Question
    const answered = fake.ask("AskUserQuestion", first);
    await answer((await pendingQuestions(1))[0].id, { [DB]: ["SQLite"] });
    await answered;
    fake.emit(toolUse(second));
    void fake.ask("AskUserQuestion", second);
    await pendingQuestions(1);

    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    fake.exit("Claude exited with code 130.");
    await h.settledRun(1);
    expect(await entries(body.runId)).toEqual(["[Used AskUserQuestion]", "Database → SQLite", "Checks → abandoned"]);
  });
});
