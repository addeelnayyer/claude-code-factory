import { describe, expect, test } from "bun:test";
import type { ClaudeEvent } from "../src/server/claude/runner.ts";
import type { Approval } from "../src/server/board.ts";
import type { Nudge } from "../src/server/nudges.ts";
import type { AskedQuestion } from "../src/server/questions.ts";
import { transcript, type TranscriptEntry, type TranscriptRun } from "../src/server/transcript.ts";

let ids = 0;
/** Claude saying something. */
const say = (text: string): ClaudeEvent => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
/** Claude calling a tool; its ID is `id`, or a fresh one. */
const call = (name: string, input: Record<string, unknown> = {}, id = `t-${++ids}`): ClaudeEvent => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
});
/** What a tool call returned. */
const result = (id: string, content: unknown, isError = false): ClaudeEvent => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(isError && { is_error: true }) }] },
});
const succeeded = (text = "Done."): ClaudeEvent => ({ type: "result", subtype: "success", is_error: false, result: text });

const running = (events: ClaudeEvent[], more: Partial<TranscriptRun> = {}): TranscriptRun => ({
  events,
  questions: [],
  approvals: [],
  nudges: [],
  status: "running",
  summary: null,
  startedAt: "2026-10-23T10:00:00.000Z",
  endedAt: null,
  tokens: null,
  ...more,
});
const finished = (events: ClaudeEvent[], more: Partial<TranscriptRun> = {}) =>
  running(events, { status: "finished", endedAt: "2026-10-23T10:12:30.000Z", tokens: tokens(1_200_000), ...more });
const tokens = (total: number) => ({ input: total, output: 0, cacheRead: 0, cacheWrite: 0, total });

/** Each entry in brief: a message's text, a tool row's summary, a Question's outcomes or the end. */
const brief = (run: TranscriptRun) =>
  transcript(run).entries.map(e => {
    switch (e.kind) {
      case "message":
        return e.text;
      case "tools":
        return `[${e.summary}]${e.changes ? ` +${e.changes.added} −${e.changes.removed}` : ""}${e.interrupted ? " interrupted" : ""}`;
      case "question":
        return `? ${e.questions.map(q => `${q.label} → ${q.outcome ?? "awaiting"}`).join("; ")}`;
      case "approval":
        return `! ${e.text}`;
      case "nudge":
        return `> ${e.text}${e.timing === "now" ? " (now)" : ""}${e.state === "heard" ? "" : ` (${e.state})`}`;
      case "end":
        return e.outcome === "finished" ? `finished in ${e.durationMs}ms, ${e.tokens} tokens` : `failed: ${e.reason}`;
    }
  });
const summaries = (...events: ClaudeEvent[]) => brief(running(events));

describe("A Run's Transcript", () => {
  test("interleaves Claude's messages with the tool calls made between them, each stretch of calls as one row", () => {
    expect(
      summaries(
        say("Let me look around."),
        call("Read", { file_path: "/repo/src/a.ts" }),
        call("Read", { file_path: "/repo/src/b.ts" }),
        call("Bash", { command: "bun test" }),
        say("Now the fix."),
        call("Edit", { file_path: "/repo/src/a.ts", old_string: "a", new_string: "b" }),
        say("Done, tests pass."),
      ),
    ).toEqual(["Let me look around.", "[Read 2 files, ran 1 command]", "Now the fix.", "[Edited a.ts] +1 −1", "Done, tests pass."]);
  });

  test("a message's Markdown is kept as Claude wrote it, and blank text makes no entry", () => {
    expect(summaries(say("Use `bun test`:\n\n- **one**\n- two\n"), say("   "))).toEqual(["Use `bun test`:\n\n- **one**\n- two"]);
  });

  test("a row of one call names it in full", () => {
    const one = (name: string, input: Record<string, unknown> = {}) => summaries(call(name, input))[0];
    expect(one("Read", { file_path: "/repo/src/server/runs.ts" })).toBe("[Read runs.ts]");
    expect(one("Bash", { command: "git status" })).toBe("[Ran git status]");
    expect(one("Grep", { pattern: "TODO" })).toBe("[Searched TODO]");
    expect(one("Glob", { pattern: "**/*.ts" })).toBe("[Searched **/*.ts]");
    expect(one("Edit", { file_path: "/repo/a.ts" })).toBe("[Edited a.ts] +0 −0");
    expect(one("MultiEdit", { file_path: "/repo/b.ts" })).toBe("[Edited b.ts] +0 −0");
    expect(one("Write", { file_path: "/repo/new.test.ts" })).toBe("[Created new.test.ts] +0 −0");
    expect(one("WebFetch", { url: "https://example.com/docs" })).toBe("[Fetched https://example.com/docs]");
    expect(one("WebSearch", { query: "bun sqlite" })).toBe("[Searched the web]");
    expect(one("TodoWrite", { todos: [] })).toBe("[Updated the plan]");
    expect(one("mcp__linear__get_issue", { id: "X-1" })).toBe("[Used mcp__linear__get_issue]");
  });

  test("a row of several calls counts them per verb, in the order each verb first appears", () => {
    expect(
      summaries(
        call("Bash", { command: "ls" }),
        call("Read", { file_path: "/r/a.ts" }),
        call("Grep", { pattern: "x" }),
        call("Bash", { command: "pwd" }),
        call("Glob", { pattern: "*.ts" }),
        call("Read", { file_path: "/r/b.ts" }),
        call("WebFetch", { url: "https://a.example" }),
        call("WebFetch", { url: "https://b.example" }),
      ),
    ).toEqual(["[Ran 2 commands, read 2 files, searched 2 patterns, fetched 2 pages]"]);
  });

  test("in a row of several calls, edits name their file until there are several, and the rest read as in a single call", () => {
    expect(
      summaries(
        call("Write", { file_path: "/r/re-review.test.ts" }),
        call("Bash", { command: "bun test" }),
        call("Edit", { file_path: "/r/runs.ts" }),
        call("MultiEdit", { file_path: "/r/runs.ts" }),
        call("WebSearch", { query: "a" }),
        call("WebSearch", { query: "b" }),
        call("TodoWrite", { todos: [] }),
        call("TodoWrite", { todos: [] }),
        call("mcp__x__y", {}),
      ),
    ).toEqual(["[Created re-review.test.ts, ran 1 command, edited runs.ts, searched the web, updated the plan, used mcp__x__y] +0 −0"]);
    expect(
      summaries(
        call("Edit", { file_path: "/r/a.ts" }),
        call("MultiEdit", { file_path: "/r/b.ts" }),
        call("Write", { file_path: "/r/c.ts" }),
        call("Write", { file_path: "/r/d.ts" }),
        call("Read", { file_path: "/r/a.ts" }),
      ),
    ).toEqual(["[Edited 2 files, created 2 files, read 1 file] +0 −0"]);
  });

  test("an opened row shows each call's input and the result attached to it by its ID", () => {
    const { entries } = transcript(
      running([
        call("Bash", { command: "git status", description: "Show status" }, "t-a"),
        call("Read", { file_path: "/r/a.ts" }, "t-b"),
        call("TodoWrite", { todos: [] }, "t-c"),
        call("mcp__x__y", { id: 3 }, "t-d"),
        result("t-b", [{ type: "text", text: "line 1" }, { type: "text", text: "line 2" }]),
        result("t-a", "On branch main"),
      ]),
    );
    expect(entries).toEqual([
      {
        kind: "tools",
        key: "t-a",
        summary: "Ran 1 command, read 1 file, updated the plan, used mcp__x__y",
        failed: false,
        interrupted: false,
        changes: null,
        calls: [
          { id: "t-a", name: "Bash", input: "git status", result: "On branch main", isError: false, interrupted: false, diff: null },
          { id: "t-b", name: "Read", input: "/r/a.ts", result: "line 1\nline 2", isError: false, interrupted: false, diff: null },
          { id: "t-c", name: "TodoWrite", input: "", result: null, isError: false, interrupted: false, diff: null },
          { id: "t-d", name: "mcp__x__y", input: '{\n  "id": 3\n}', result: null, isError: false, interrupted: false, diff: null },
        ],
      },
    ]);
  });

  test("a result marked as an error marks its call and its row failed", () => {
    const { entries } = transcript(
      running([call("Bash", { command: "ls" }, "t-a"), call("Bash", { command: "false" }, "t-b"), result("t-a", "a.ts"), result("t-b", "exit 1", true)]),
    );
    expect(entries).toMatchObject([
      { kind: "tools", failed: true, calls: [{ id: "t-a", isError: false }, { id: "t-b", isError: true, result: "exit 1" }] },
    ]);
  });

  test("thinking and the init event make no entries, and the init event's model is the Run's", () => {
    const run = running([
      { type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-5" },
      { type: "assistant", message: { content: [{ type: "thinking", thinking: "Hmm." }] } },
      say("Hello."),
      { type: "rate_limit_event", rate_limit_info: {} },
    ]);
    expect(transcript(run)).toMatchObject({ model: "claude-opus-5-5", entries: [{ kind: "message", key: "m-2", text: "Hello." }] });
    expect(transcript(running([say("Hi.")])).model).toBeNull();
  });

  test("a finished Run ends with Claude's final result as a message and a footer with its duration and tokens", () => {
    expect(brief(finished([say("Working on it."), call("Bash", { command: "ls" }), succeeded("All done.")]))).toEqual([
      "Working on it.",
      "[Ran ls]",
      "All done.",
      "finished in 750000ms, 1200000 tokens",
    ]);
  });

  test("a final result that repeats Claude's last message isn't shown twice", () => {
    expect(brief(finished([say("All done."), succeeded("All done.")]))).toEqual(["All done.", "finished in 750000ms, 1200000 tokens"]);
  });

  test("a failed Run ends with why, whether Claude reported it or the board did", () => {
    const claudeFailed: ClaudeEvent = { type: "result", subtype: "error_max_turns", is_error: true };
    expect(brief(running([say("Trying."), claudeFailed], { status: "failed", summary: "Claude stopped with error_max_turns." }))).toEqual([
      "Trying.",
      "failed: Claude stopped with error_max_turns.",
    ]);
    expect(brief(running([claudeFailed], { status: "failed" }))).toEqual(["failed: Claude stopped with error_max_turns."]);
    expect(brief(running([say("Done."), succeeded()], { status: "failed", summary: "git push failed: rejected" }))).toEqual([
      "Done.",
      "failed: git push failed: rejected",
    ]);
    expect(brief(running([say("Working.")], { status: "stopped", summary: "Stopped." }))).toEqual(["Working.", "failed: Stopped."]);
    expect(brief(running([], { status: "interrupted", summary: "The orchestrator restarted." }))).toEqual(["failed: The orchestrator restarted."]);
  });

  test("an active Run has no end entry yet", () => {
    expect(brief(running([say("Working.")]))).toEqual(["Working."]);
    expect(brief(running([], { status: "queued" }))).toEqual([]);
  });
});

describe("A Question in a Run's Transcript", () => {
  const question = (q: Partial<AskedQuestion> & { questions: AskedQuestion["questions"] }): AskedQuestion => ({
    id: 1,
    requestedAt: "2026-10-23T10:01:00.000Z",
    outcome: "pending",
    answers: null,
    note: null,
    ...q,
  });
  const choice = (question: string, header: string) => ({ question, header, multiSelect: false, options: [{ label: "A", description: "" }] });
  const DB = choice("Which database?", "Database");
  const CHECKS = choice("Which checks?", "Checks");

  test("sits at the AskUserQuestion call that made it, never folded into a row of calls", () => {
    const asked = question({ questions: [DB, CHECKS] });
    expect(
      brief(
        running(
          [call("Read", { file_path: "/r/a.ts" }), call("AskUserQuestion", { questions: [DB, CHECKS] }), call("Bash", { command: "ls" })],
          { questions: [asked] },
        ),
      ),
    ).toEqual(["[Read a.ts]", "? Database → awaiting; Checks → awaiting", "[Ran ls]"]);
  });

  test("shows each question's outcome: the answer, the Skip with its note, or abandoned", () => {
    const at = (q: AskedQuestion) => brief(running([call("AskUserQuestion", { questions: q.questions })], { questions: [q] }));
    expect(at(question({ questions: [DB, CHECKS], outcome: "answered", answers: { [DB.question]: "SQLite", [CHECKS.question]: "Lint, Types" } }))).toEqual([
      "? Database → SQLite; Checks → Lint, Types",
    ]);
    expect(at(question({ questions: [DB], outcome: "skipped", note: "Wait for QA." }))).toEqual(["? Database → Skipped: Wait for QA."]);
    expect(at(question({ questions: [DB], outcome: "skipped" }))).toEqual(["? Database → Skipped"]);
    expect(at(question({ questions: [DB], outcome: "abandoned" }))).toEqual(["? Database → abandoned"]);
    expect(at(question({ questions: [{ ...DB, header: "" }] }))).toEqual(["? Which database? → awaiting"]);
  });

  test("each AskUserQuestion call is matched to its own Question by its questions' text, in order", () => {
    const first = question({ id: 1, questions: [DB], outcome: "answered", answers: { [DB.question]: "SQLite" } });
    const second = question({ id: 2, questions: [CHECKS], outcome: "abandoned" });
    const { entries } = transcript(
      running(
        [
          call("AskUserQuestion", { questions: "not a list" }, "t-bad"),
          result("t-bad", "The user declined.", true),
          call("AskUserQuestion", { questions: [DB] }),
          call("AskUserQuestion", { questions: [CHECKS] }),
        ],
        { questions: [second, first] },
      ),
    );
    expect(entries).toMatchObject([
      { kind: "tools", summary: "Used AskUserQuestion", failed: true },
      { kind: "question", key: "q-1", questions: [{ label: "Database", outcome: "SQLite" }] },
      { kind: "question", key: "q-2", questions: [{ label: "Checks", outcome: "abandoned" }] },
    ]);
  });

  test("a Question that matches no call goes at the end, before the end entry", () => {
    const asked = question({ questions: [DB], outcome: "abandoned" });
    expect(brief(running([say("Hi.")], { questions: [asked], status: "stopped", summary: "Stopped." }))).toEqual([
      "Hi.",
      "? Database → abandoned",
      "failed: Stopped.",
    ]);
  });
});

describe("An Approval in a Run's Transcript", () => {
  let approvalIds = 0;
  const approval = (toolName: string, input: Record<string, unknown>, decision: Approval["decision"], pattern = `${toolName}(*)`): Approval => ({
    id: ++approvalIds,
    runId: 1,
    toolName,
    input,
    pattern,
    decision,
    requestedAt: "2026-10-23T10:01:00.000Z",
  });
  const PUSH = { command: "git push" };

  test("sits at the call it concerns, splitting the row of calls it falls in, and reads as what came of it", () => {
    const at = (a: Approval) =>
      brief(running([call("Read", { file_path: "/r/a.ts" }), call("Bash", PUSH), call("Bash", { command: "ls" })], { approvals: [a] }));
    expect(at(approval("Bash", PUSH, "approved", "Bash(git push:*)"))).toEqual(["[Read a.ts]", "! Approved Bash(git push:*)", "[Ran 2 commands]"]);
    expect(at(approval("Bash", PUSH, "denied"))).toEqual(["[Read a.ts]", "! Denied Bash: git push", "[Ran 2 commands]"]);
    expect(at(approval("Bash", PUSH, "abandoned"))).toEqual(["[Read a.ts]", "! Abandoned Bash: git push", "[Ran 2 commands]"]);
    expect(at(approval("Bash", PUSH, null))).toEqual(["[Read a.ts]", "! Awaiting a decision on Bash: git push", "[Ran 2 commands]"]);
  });

  test("is matched to the first unmatched call with the same tool name and input, whatever order its input's keys are in", () => {
    const first = approval("Bash", PUSH, "approved", "Bash(git push)");
    const second = approval("Bash", PUSH, "denied");
    const edit = approval("Edit", { new_string: "b", file_path: "/r/a.ts", old_string: "a" }, null);
    expect(
      brief(
        running(
          [
            call("Bash", { command: "git push", description: "Push" }),
            call("Bash", PUSH),
            say("Again."),
            call("Bash", PUSH),
            call("Edit", { file_path: "/r/a.ts", old_string: "a", new_string: "b" }),
          ],
          { approvals: [first, second, edit] },
        ),
      ),
    ).toEqual([
      "[Ran git push]",
      "! Approved Bash(git push)",
      "[Ran git push]",
      "Again.",
      "! Denied Bash: git push",
      "[Ran git push]",
      "! Awaiting a decision on Edit: /r/a.ts",
      "[Edited a.ts] +1 −1",
    ]);
  });

  test("one that matches no call goes at the end, before the end entry", () => {
    const { entries } = transcript(
      running([say("Hi.")], { approvals: [approval("WebFetch", { url: "https://x.example" }, "denied")], status: "stopped", summary: "Stopped." }),
    );
    expect(entries.map(e => e.kind)).toEqual(["message", "approval", "end"]);
    expect(entries[1]).toEqual({ kind: "approval", key: `a-${approvalIds}`, decision: "denied", text: "Denied WebFetch: https://x.example" });
    expect(brief(running([], { approvals: [approval("mcp__x__y", { id: 1 }, null)] }))).toEqual(["! Awaiting a decision on mcp__x__y"]);
  });
});

describe("What an active Run is doing now", () => {
  const STARTED = "2026-10-23T10:00:00.000Z";
  const activity = (run: TranscriptRun) => transcript(run).activity;
  const todos = (...items: { content: string; activeForm: string; status: string }[]) => call("TodoWrite", { todos: items });

  test("is the latest plan's item in progress", () => {
    const run = running([
      todos({ content: "Read the code", activeForm: "Reading the code", status: "in_progress" }),
      todos(
        { content: "Read the code", activeForm: "Reading the code", status: "completed" },
        { content: "Write the tests", activeForm: "Writing the tests", status: "in_progress" },
      ),
      call("Bash", { command: "bun test" }),
    ]);
    expect(activity(run)).toEqual({ label: "Writing the tests", since: STARTED });
  });

  test("falls back to the call in flight, then to Working", () => {
    const done = { content: "Read", activeForm: "Reading", status: "completed" };
    expect(activity(running([todos(done), call("Bash", { command: "bun test" }, "t-a"), call("Read", { file_path: "/r/a.ts" }, "t-b"), result("t-b", "x")]))).toEqual({
      label: "Running bun test",
      since: STARTED,
    });
    expect(activity(running([call("Edit", { file_path: "/r/a.ts" })]))?.label).toBe("Editing a.ts");
    expect(activity(running([call("Agent", { description: "Find callers" })]))?.label).toBe("Running agent: Find callers");
    expect(activity(running([call("Bash", { command: "ls" }, "t-c"), result("t-c", "a.ts"), say("Thinking about it.")]))?.label).toBe("Working");
    expect(activity(running([], { status: "awaiting_approval" }))?.label).toBe("Working");
  });

  test("reads as waiting for a free slot while the Run is queued", () => {
    expect(activity(running([], { status: "queued" }))).toEqual({ label: "Waiting for a free slot", since: STARTED });
  });

  test("is nothing once the Run has ended", () => {
    const plan = todos({ content: "Fix", activeForm: "Fixing", status: "in_progress" });
    expect(activity(finished([plan, succeeded()]))).toBeNull();
    expect(activity(running([plan], { status: "failed", summary: "Boom." }))).toBeNull();
  });
});

describe("An edit in a Run's Transcript", () => {
  const diffOf = (...events: ClaudeEvent[]) => {
    const entry = transcript(running(events)).entries[0]!;
    if (entry.kind !== "tools") throw new Error("not a row of calls");
    return { changes: entry.changes, diffs: entry.calls.map(c => c.diff) };
  };

  test("an Edit shows its old and new text as a line diff, and counts the lines it changed", () => {
    expect(diffOf(call("Edit", { file_path: "/r/a.ts", old_string: "one\ntwo\nthree", new_string: "one\n2\nthree\nfour" }))).toEqual({
      changes: { added: 2, removed: 1 },
      diffs: [
        [
          [
            { kind: "same", text: "one" },
            { kind: "removed", text: "two" },
            { kind: "added", text: "2" },
            { kind: "same", text: "three" },
            { kind: "added", text: "four" },
          ],
        ],
      ],
    });
  });

  test("a MultiEdit shows each of its edits and sums them", () => {
    const edits = [
      { old_string: "a", new_string: "b" },
      { old_string: "c\nd", new_string: "" },
    ];
    expect(diffOf(call("MultiEdit", { file_path: "/r/a.ts", edits }))).toEqual({
      changes: { added: 1, removed: 3 },
      diffs: [
        [
          [
            { kind: "removed", text: "a" },
            { kind: "added", text: "b" },
          ],
          [
            { kind: "removed", text: "c" },
            { kind: "removed", text: "d" },
          ],
        ],
      ],
    });
  });

  test("a Write counts all of its content as added", () => {
    expect(diffOf(call("Write", { file_path: "/r/new.ts", content: "x\ny\n" }))).toEqual({
      changes: { added: 2, removed: 0 },
      diffs: [
        [
          [
            { kind: "added", text: "x" },
            { kind: "added", text: "y" },
          ],
        ],
      ],
    });
  });

  test("a row's badge sums its edits and writes, leaving out calls that failed and rows without edits", () => {
    expect(
      summaries(
        call("Edit", { file_path: "/r/a.ts", old_string: "a", new_string: "b\nc" }),
        call("Write", { file_path: "/r/b.ts", content: "1\n2\n3" }),
        call("Edit", { file_path: "/r/c.ts", old_string: "gone", new_string: "" }, "t-bad"),
        result("t-bad", "String not found", true),
        call("Read", { file_path: "/r/a.ts" }),
        say("Now tests."),
        call("Bash", { command: "bun test" }),
      ),
    ).toEqual(["[Edited 2 files, created b.ts, read 1 file] +5 −1", "Now tests.", "[Ran bun test]"]);
  });
});

describe("A subagent in a Run's Transcript", () => {
  const inside = (event: ClaudeEvent): ClaudeEvent => ({ ...event, parent_tool_use_id: "t-agent" });

  test("reads as one call with only its final result", () => {
    const { entries } = transcript(
      running([
        call("Task", { description: "Find callers", prompt: "Look for callers of runs.ts", subagent_type: "Explore" }, "t-agent"),
        inside(say("Searching.")),
        inside(call("Grep", { pattern: "runs" }, "t-inner")),
        inside(result("t-inner", "src/a.ts")),
        inside(call("TodoWrite", { todos: [{ content: "Look", activeForm: "Looking", status: "in_progress" }] })),
        result("t-agent", [{ type: "text", text: "Two callers: a.ts and b.ts." }]),
        call("Agent", { description: "Check tests" }),
      ]),
    );
    expect(entries).toMatchObject([
      {
        kind: "tools",
        summary: "Ran 2 agents",
        calls: [
          { id: "t-agent", name: "Task", input: "Find callers", result: "Two callers: a.ts and b.ts." },
          { name: "Agent", input: "Check tests", result: null },
        ],
      },
    ]);
    expect(summaries(call("Agent", { description: "Check tests" }))).toEqual(["[Ran agent: Check tests]"]);
  });

  test("its calls don't say what the Run is doing now", () => {
    const run = running([call("Agent", { description: "Find callers" }, "t-agent"), inside(call("Bash", { command: "ls" }))]);
    expect(transcript(run).activity?.label).toBe("Running agent: Find callers");
  });
});

describe("A Nudge in a Run's Transcript", () => {
  let nudgeIds = 0;
  const nudge = (text: string, afterSeq: number | null, state: Nudge["state"] = "heard", timing: Nudge["timing"] = "next"): Nudge => ({
    id: ++nudgeIds,
    runId: 1,
    text,
    timing,
    state,
    sentAt: "2026-10-23T10:01:00.000Z",
    afterSeq,
  });
  const reply = (text: string): ClaudeEvent => ({ type: "result", subtype: "success", is_error: false, result: text });

  test("reads as the user's own message, after the event it was sent after, marked waiting until heard", () => {
    const run = running([say("Running the tests."), call("Bash", { command: "bun test" }), say("All pass.")], {
      nudges: [nudge("Run only a.test.ts.", 1), nudge("And b.test.ts.", 1, "waiting"), nudge("Hi.", null)],
    });
    expect(brief(run)).toEqual(["> Hi.", "Running the tests.", "[Ran bun test]", "> Run only a.test.ts.", "> And b.test.ts. (waiting)", "All pass."]);
    expect(transcript(run).entries.find(e => e.kind === "nudge")).toEqual({ kind: "nudge", key: "n-3", id: 3, text: "Hi.", timing: "next", state: "heard" });
  });

  test("withdrawn, stays where it was sent, marked withdrawn", () => {
    const run = finished([call("Bash", { command: "bun test" }), reply("Login analysed.")], { nudges: [nudge("Check logout too.", 0, "withdrawn")] });
    expect(brief(run)).toEqual(["[Ran bun test]", "> Check logout too. (withdrawn)", "Login analysed.", "finished in 750000ms, 1200000 tokens"]);
  });

  test("still waiting when its Run was Stopped reads where it was sent, marked not heard", () => {
    const run = running([call("Bash", { command: "bun test" })], {
      status: "stopped",
      summary: "Stopped.",
      endedAt: "2026-10-23T10:02:00.000Z",
      nudges: [nudge("Run only a.test.ts.", 0, "not_heard")],
    });
    expect(brief(run).slice(0, 2)).toEqual(["[Ran bun test]", "> Run only a.test.ts. (not_heard)"]);
  });

  test("splits a row of tool calls it was sent among", () => {
    const run = running([call("Read", { file_path: "/a.ts" }), call("Read", { file_path: "/b.ts" })], { nudges: [nudge("Stop reading.", 0)] });
    expect(brief(run)).toEqual(["[Read a.ts]", "> Stop reading.", "[Read b.ts]"]);
  });

  test("earlier turns' replies read as Claude's messages, and the Run's result is its last", () => {
    const run = finished([say("Looking."), reply("Login analysed."), say("Logout too."), reply("Both analysed.")], { nudges: [nudge("Logout too?", 0)] });
    expect(brief(run)).toEqual(["Looking.", "> Logout too?", "Login analysed.", "Logout too.", "Both analysed.", "finished in 750000ms, 1200000 tokens"]);
  });

  test("sent Now, it follows the tool calls it cut short, which read as interrupted and not as what they returned", () => {
    const rejected = "The user doesn't want to proceed with this tool use. The tool use was rejected.";
    const cutShort: ClaudeEvent = { type: "result", subtype: "error_during_execution", is_error: true };
    const run = finished(
      [
        call("Read", { file_path: "/a.ts" }, "r-1"),
        result("r-1", "a"),
        call("Bash", { command: "bun test" }, "b-1"),
        call("Bash", { command: "bun run lint" }, "b-2"),
        result("b-1", rejected, true),
        result("b-2", rejected, true),
        cutShort,
        reply("Ran only a.test.ts."),
      ],
      { nudges: [nudge("Only a.test.ts.", 3, "heard", "now")] },
    );
    expect(brief(run)).toEqual(["[Read 1 file, ran 2 commands] interrupted", "> Only a.test.ts. (now)", "Ran only a.test.ts.", "finished in 750000ms, 1200000 tokens"]);
    const [tools] = transcript(run).entries as Extract<TranscriptEntry, { kind: "tools" }>[];
    expect(tools!.failed).toBe(false);
    expect(tools!.calls.map(c => [c.result, c.interrupted])).toEqual([["a", false], [null, true], [null, true]]);
  });

  test("a call under way that returns before a Now Nudge's interrupt lands keeps what it returned", () => {
    const run = running([call("Read", { file_path: "/a.ts" }, "r-1"), result("r-1", "a"), { type: "result", subtype: "success", is_error: false, result: "Read." }], {
      nudges: [nudge("Stop.", 0, "heard", "now")],
    });
    const [tools] = transcript(run).entries as Extract<TranscriptEntry, { kind: "tools" }>[];
    expect(tools!.calls.map(c => [c.result, c.interrupted])).toEqual([["a", false]]);
  });

  test("a Now Nudge still waiting interrupts nothing yet", () => {
    const run = running([call("Bash", { command: "bun test" })], { nudges: [nudge("Stop.", 0, "waiting", "now")] });
    expect(brief(run)).toEqual(["[Ran bun test]", "> Stop. (now) (waiting)"]);
    expect(transcript(run).activity?.label).toBe("Running bun test");
  });

  test("an earlier turn's reply that repeats Claude's last message isn't shown twice", () => {
    const run = finished([say("Login analysed."), reply("Login analysed."), say("Both analysed."), reply("Both analysed.")]);
    expect(brief(run)).toEqual(["Login analysed.", "Both analysed.", "finished in 750000ms, 1200000 tokens"]);
  });
});
