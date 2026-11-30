// A Run's Transcript: what it did, in order, built from its stored events. Pure, so the web client builds the same one.
import { isActive, needsRetry, type Approval, type RunStatus } from "./board.ts";
import type { ClaudeEvent } from "./claude/runner.ts";
import type { Nudge } from "./nudges.ts";
import { ASK_USER_QUESTION, parseChoices, type AskedQuestion } from "./questions.ts";
import type { RunTokens } from "./run-tokens.ts";

/** One tool call, with what it returned once it has. */
export type ToolCall = {
  id: string;
  name: string;
  /** Its command, file path, pattern or URL; otherwise its whole input. */
  input: string;
  /** Null until the call returns, and for a call a Now Nudge interrupted. */
  result: string | null;
  isError: boolean;
  /** Cancelled by a Now Nudge, so it returned nothing of its own. */
  interrupted: boolean;
  /** An Edit's, MultiEdit's or Write's lines, one hunk per edit; null for any other call. */
  diff: DiffLine[][] | null;
};

/** One line of an edit: kept, added or removed. */
export type DiffLine = { kind: "same" | "added" | "removed"; text: string };

/** Lines added and removed by edits and writes. */
export type Changes = { added: number; removed: number };

export type TranscriptEntry =
  /** One of Claude's text messages, as Markdown. */
  | { kind: "message"; key: string; text: string }
  /**
   * Consecutive tool calls, summarised; `key` is the first call's ID. `changes` counts its edits that didn't fail, null
   * without any; `interrupted` says whether a Now Nudge cut any of its calls short.
   */
  | { kind: "tools"; key: string; summary: string; failed: boolean; interrupted: boolean; changes: Changes | null; calls: ToolCall[] }
  /** An Approval at the call it concerns, read as what came of it: approved, denied, abandoned, or null while awaiting a decision. */
  | { kind: "approval"; key: string; decision: Approval["decision"]; text: string }
  /** A Question at the call that asked it: each question's header (or text) and what came of it, null while pending. */
  | { kind: "question"; key: string; questions: { label: string; outcome: string | null }[] }
  /** A Nudge, as the user's own message, where it was sent. */
  | { kind: "nudge"; key: string; id: number; text: string; timing: Nudge["timing"]; state: Nudge["state"] }
  | { kind: "end"; key: string; outcome: "finished"; durationMs: number | null; tokens: number | null }
  | { kind: "end"; key: string; outcome: "failed"; reason: string };

/** What an active Run is doing now, and since when the Run has been going; null once it has ended. */
export type Activity = { label: string; since: string } | null;

export type Transcript = { entries: TranscriptEntry[]; model: string | null; activity: Activity };

/** What the Transcript is built from: the Run details the API returns. */
export type TranscriptRun = {
  events: ClaudeEvent[];
  questions: AskedQuestion[];
  approvals: Approval[];
  nudges: Nudge[];
  status: RunStatus;
  /** The board's word on how the Run ended: Claude's result, or why it failed. */
  summary: string | null;
  startedAt: string;
  endedAt: string | null;
  tokens: RunTokens | null;
};

type Input = Record<string, unknown>;
type Content = { type: string; id?: string; text?: string; name?: string; input?: Input };
type ToolResult = { type: string; tool_use_id?: string; content?: unknown; is_error?: boolean };

/**
 * The Run's Transcript. Each maximal stretch of tool calls not interrupted by a message, a Question or an Approval is one
 * `tools` entry; each AskUserQuestion call is matched to the Question it made, in order, by its questions' text, and each
 * other call to the first unmatched Approval with its tool and input, which goes just before it. A Question or Approval
 * that matches no call goes at the end. Each Nudge goes after the event it was sent after. One heard Now interrupts the
 * calls under way, which go just before it, unless they return before its turn ends: Claude rejects the calls it
 * cancels. Each turn's reply that doesn't repeat Claude's last message reads as a message, but for the Run's own result
 * once it has ended. A subagent's own events make no entries: its call's result is all it shows. A Run that has ended
 * ends with an `end` entry.
 */
export function transcript(run: TranscriptRun): Transcript {
  const entries: TranscriptEntry[] = [];
  /** Each call, with its tool and raw input, by its ID. */
  const calls = new Map<string, { call: ToolCall; use: Use }>();
  const unmatched = [...run.questions];
  const unapproved = run.approvals.map(approval => ({ approval, input: canonical(approval.input) }));
  /** The latest plan's items, from TodoWrite. */
  let todos: Todo[] = [];
  /** The row of calls being added to, with each call's tool and raw input, which its summary reads. */
  let group: { entry: Extract<TranscriptEntry, { kind: "tools" }>; uses: Use[] } | null = null;
  let model: string | null = null;
  let result: ClaudeEvent | null = null;
  /** The message the latest result made, if it made one. */
  let reply: TranscriptEntry | null = null;
  const nudgesAfter = new Map<number | null, Nudge[]>();
  for (const n of run.nudges) nudgesAfter.set(n.afterSeq, [...(nudgesAfter.get(n.afterSeq) ?? []), n]);
  const addNudges = (afterSeq: number | null) => {
    for (const { id, text, timing, state } of nudgesAfter.get(afterSeq) ?? []) {
      if (timing === "now" && state === "heard") for (const { call } of calls.values()) call.interrupted ||= call.result === null;
      entries.push({ kind: "nudge", key: `n-${id}`, id, text, timing, state });
      group = null;
    }
  };

  addNudges(null);
  run.events.forEach((event, i) => {
    read(event, i);
    addNudges(i);
  });

  function read(event: ClaudeEvent, i: number) {
    if (event.parent_tool_use_id) return;
    if (event.type === "system" && event.subtype === "init" && typeof event.model === "string") model = event.model;
    if (event.type === "result") {
      result = event;
      const text = succeeded(event) && typeof event.result === "string" ? event.result.trim() : "";
      const last = entries.filter(e => e.kind === "message").at(-1) as { text: string } | undefined;
      reply = text && last?.text !== text ? { kind: "message", key: `r-${i}`, text } : null;
      if (reply) entries.push(reply);
      group = null;
    }
    if (event.type === "user") {
      for (const c of contentOf<ToolResult>(event)) {
        const call = c.type === "tool_result" && c.tool_use_id ? calls.get(c.tool_use_id)?.call : undefined;
        if (!call) continue;
        if (call.interrupted && c.is_error === true) continue; // what it returned is Claude rejecting it
        call.interrupted = false; // it returned before the interrupt landed
        call.result = resultText(c.content);
        call.isError = c.is_error === true;
      }
    }
    if (event.type !== "assistant") return;
    contentOf<Content>(event).forEach((c, j) => {
      if (c.type === "text" && c.text?.trim()) {
        entries.push({ kind: "message", key: j ? `m-${i}.${j}` : `m-${i}`, text: c.text.trim() });
        group = null;
      }
      if (c.type !== "tool_use") return;
      const name = c.name ?? "tool";
      const input = c.input ?? {};
      const question = name === ASK_USER_QUESTION ? matchQuestion(unmatched, input) : null;
      if (question) {
        entries.push(questionEntry(question));
        group = null;
        return;
      }
      const approval = matchApproval(unapproved, name, input);
      if (approval) {
        entries.push(approvalEntry(approval));
        group = null;
      }
      if (name === "TodoWrite" && Array.isArray(input.todos)) todos = input.todos as Todo[];
      const id = c.id ?? `${i}.${j}`;
      const call: ToolCall = { id, name, input: describeInput(name, input), result: null, isError: false, interrupted: false, diff: diffOf(name, input) };
      const use = { name, input };
      calls.set(id, { call, use });
      if (!group) {
        group = { entry: { kind: "tools", key: id, summary: "", failed: false, interrupted: false, changes: null, calls: [] }, uses: [] };
        entries.push(group.entry);
      }
      group.entry.calls.push(call);
      group.uses.push(use);
      group.entry.summary = summarise(group.uses);
    });
  }

  // An ended Run's own result reads in its end.
  if (reply && !isActive(run.status)) entries.splice(entries.indexOf(reply), 1);

  for (const entry of entries) {
    if (entry.kind !== "tools") continue;
    entry.failed = entry.calls.some(c => c.isError);
    entry.interrupted = entry.calls.some(c => c.interrupted);
    entry.changes = changesOf(entry.calls.filter(c => !c.isError));
  }
  entries.push(...unmatched.map(questionEntry), ...unapproved.map(u => approvalEntry(u.approval)));
  entries.push(...endOf(run, result, entries));
  const inFlight = [...calls.values()].filter(c => c.call.result === null && !c.call.interrupted).at(-1);
  return { entries, model, activity: activityOf(run, todos, inFlight?.use ?? null) };
}

type Todo = { content?: string; activeForm?: string; status?: string };

/**
 * What an active Run is doing now: the latest plan's item in progress, else the latest call still in flight, else just
 * working. A queued Run waits for a free slot.
 */
function activityOf(run: TranscriptRun, todos: Todo[], inFlight: Use | null): Activity {
  if (!isActive(run.status)) return null;
  const doing = todos.find(t => t.status === "in_progress");
  const label =
    run.status === "queued"
      ? "Waiting for a free slot"
      : doing?.activeForm || doing?.content || (inFlight && capitalise(verbOf(inFlight.name).now(inFlight.input))) || "Working";
  return { label, since: run.startedAt };
}

/** The Approval asked about a call, taken out of `unapproved` (each with its input as canonical JSON); null when there was none. */
function matchApproval(unapproved: { approval: Approval; input: string }[], name: string, input: Input) {
  if (!unapproved.some(u => u.approval.toolName === name)) return null;
  const key = canonical(input);
  const at = unapproved.findIndex(u => u.approval.toolName === name && u.input === key);
  return at < 0 ? null : unapproved.splice(at, 1)[0]!.approval;
}

/** A value as JSON with every object's keys sorted, so equal inputs compare equal. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

function approvalEntry({ id, toolName, input, pattern, decision }: Approval): TranscriptEntry {
  const value = primaryInput(input);
  const call = value === null ? toolName : `${toolName}: ${value}`;
  const text = decision ? { approved: `Approved ${pattern}`, denied: `Denied ${call}`, abandoned: `Abandoned ${call}` }[decision] : `Awaiting a decision on ${call}`;
  return { kind: "approval", key: `a-${id}`, decision, text };
}

/** Each input's diff, so a live Run's Transcript diffs each edit once rather than on every event. */
const diffs = new WeakMap<Input, DiffLine[][] | null>();

/** An Edit's, MultiEdit's or Write's lines, one hunk per edit; null for any other call. */
function diffOf(name: string, input: Input): DiffLine[][] | null {
  if (!diffs.has(input)) diffs.set(input, freshDiff(name, input));
  return diffs.get(input)!;
}

function freshDiff(name: string, input: Input): DiffLine[][] | null {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  switch (name) {
    case "Edit":
      return [lineDiff(text(input.old_string), text(input.new_string))];
    case "MultiEdit":
      return Array.isArray(input.edits) ? (input.edits as Input[]).map(e => lineDiff(text(e.old_string), text(e.new_string))) : [];
    case "Write":
      return [linesOf(text(input.content)).map(added)];
    default:
      return null;
  }
}

/** The lines of `text`, without the empty one after a final newline. */
const linesOf = (text: string) => (text ? text.replace(/\n$/, "").split("\n") : []);

const same = (text: string): DiffLine => ({ kind: "same", text });
const added = (text: string): DiffLine => ({ kind: "added", text });
const removed = (text: string): DiffLine => ({ kind: "removed", text });

/** Too many line pairs to compare: such an edit reads as all its old lines removed and all its new ones added. */
const MAX_PAIRS = 250_000;

/** `before` changed into `after`, line by line, keeping their longest common run of lines. */
function lineDiff(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  if (a.length * b.length > MAX_PAIRS) return [...a.map(removed), ...b.map(added)];
  // common[i][j]: the longest common run of lines in a[i..] and b[j..].
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push(same(a[i]!));
      i++;
      j++;
    } else if (common[i + 1]![j]! >= common[i]![j + 1]!) lines.push(removed(a[i++]!));
    else lines.push(added(b[j++]!));
  }
  return [...lines, ...a.slice(i).map(removed), ...b.slice(j).map(added)];
}

/** The lines the calls' edits added and removed; null when none of them edits. */
function changesOf(calls: ToolCall[]): Changes | null {
  if (!calls.some(c => c.diff)) return null;
  const changes = { added: 0, removed: 0 };
  for (const line of calls.flatMap(c => c.diff ?? []).flat()) if (line.kind !== "same") changes[line.kind]++;
  return changes;
}

/** The Question an AskUserQuestion call made, taken out of `unmatched`; null when it made none. */
function matchQuestion(unmatched: AskedQuestion[], input: Input) {
  const choices = parseChoices(input);
  const at = choices ? unmatched.findIndex(q => sameQuestions(q.questions, choices)) : -1;
  return at < 0 ? null : unmatched.splice(at, 1)[0]!;
}

const sameQuestions = (a: { question: string }[], b: { question: string }[]) =>
  a.length === b.length && a.every((q, i) => q.question === b[i]!.question);

const questionEntry = (asked: AskedQuestion): TranscriptEntry => ({
  kind: "question",
  key: `q-${asked.id}`,
  questions: asked.questions.map(({ question, header }) => ({ label: header || question, outcome: outcomeOf(asked, question) })),
});

/** What came of one of a Question's questions: the answer Claude got, the Skip (with its note) or "abandoned"; null while pending. */
export function outcomeOf({ outcome, answers, note }: AskedQuestion, question: string): string | null {
  switch (outcome) {
    case "answered":
      return answers?.[question] ?? "";
    case "skipped":
      return note ? `Skipped: ${note}` : "Skipped";
    case "abandoned":
      return "abandoned";
    case "pending":
      return null;
  }
}

/** A finished Run's final result (unless it repeats Claude's last message) and footer; a failed Run's reason. */
function endOf(run: TranscriptRun, result: ClaudeEvent | null, entries: TranscriptEntry[]): TranscriptEntry[] {
  if (needsRetry(run.status)) {
    // The board's summary already carries a failure Claude reported; older or unexpected Runs may lack it.
    const reason = run.summary || (result && !succeeded(result) ? failureOf(result) : "The Run ended without a result.");
    return [{ kind: "end", key: "end", outcome: "failed", reason }];
  }
  if (run.status !== "finished") return [];
  const end: TranscriptEntry = {
    kind: "end",
    key: "end",
    outcome: "finished",
    durationMs: run.endedAt ? Date.parse(run.endedAt) - Date.parse(run.startedAt) : null,
    tokens: run.tokens?.total ?? null,
  };
  const final = typeof result?.result === "string" ? result.result.trim() : "";
  const last = entries.filter(e => e.kind === "message").at(-1) as { text: string } | undefined;
  const repeats = last?.text === final;
  return final && !repeats ? [{ kind: "message", key: "result", text: final }, end] : [end];
}

type Use = { name: string; input: Input };

/** A row's summary: one call named in full, or several counted per verb in the order each verb first appears. */
function summarise(uses: Use[]) {
  const verbs = new Map<Verb | string, Input[]>();
  for (const { name, input } of uses) {
    const key = VERBS[name] ?? name; // any other tool is a verb of its own
    const inputs = verbs.get(key);
    if (inputs) inputs.push(input);
    else verbs.set(key, [input]);
  }
  const phrase =
    uses.length === 1
      ? verbOf(uses[0]!.name).one(uses[0]!.input)
      : [...verbs].map(([key, inputs]) => (typeof key === "string" ? verbOf(key) : key).many(inputs)).join(", ");
  return capitalise(phrase);
}

const capitalise = (phrase: string) => phrase[0]!.toUpperCase() + phrase.slice(1);

/** How a verb reads: one call named in full, several of its calls counted, and one call while it's in flight. */
type Verb = { one(input: Input): string; many(inputs: Input[]): string; now(input: Input): string };

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
/**
 * A verb whose calls are counted, such as "ran 3 commands", and a single call named, such as "ran git status" or, in
 * flight, "running git status".
 */
const counting = (verb: string, doing: string, noun: string, name: (input: Input) => string): Verb => ({
  one: input => `${verb} ${name(input)}`,
  many: inputs => `${verb} ${count(inputs.length, noun)}`,
  now: input => `${doing} ${name(input)}`,
});
/** A verb that names its file while there's one, such as "edited runs.ts", and counts files otherwise. */
const naming = (verb: string, doing: string): Verb => {
  const many = (inputs: Input[]) => {
    const files = new Set(inputs.map(fileOf));
    return `${verb} ${files.size === 1 ? [...files][0] : count(files.size, "file")}`;
  };
  return { one: input => many([input]), many, now: input => `${doing} ${fileOf(input)}` };
};
const fixed = (phrase: string, doing: string): Verb => ({ one: () => phrase, many: () => phrase, now: () => doing });

const SEARCH = counting("searched", "searching", "pattern", input => short(String(input.pattern ?? "")));
const EDIT = naming("edited", "editing");
/** A subagent, named by its description, such as "ran agent: Find callers". */
const AGENT = counting("ran", "running", "agent", input => `agent: ${short(String(input.description ?? ""))}`);
const VERBS: Record<string, Verb> = {
  Read: counting("read", "reading", "file", fileOf),
  Grep: SEARCH,
  Glob: SEARCH,
  Bash: counting("ran", "running", "command", input => short(String(input.command ?? ""))),
  Edit: EDIT,
  MultiEdit: EDIT,
  Write: naming("created", "creating"),
  WebFetch: counting("fetched", "fetching", "page", input => short(String(input.url ?? ""))),
  WebSearch: fixed("searched the web", "searching the web"),
  TodoWrite: fixed("updated the plan", "updating the plan"),
  Agent: AGENT,
  Task: AGENT,
};
const verbOf = (tool: string) => VERBS[tool] ?? fixed(`used ${tool}`, `using ${tool}`);

/** The file's name, without its folder. */
function fileOf(input: Input) {
  return String(input.file_path ?? input.notebook_path ?? "").split("/").pop() || "a file";
}

/** The first line of `text`, cut to fit a summary row. */
function short(text: string) {
  const line = text.trim().split("\n")[0]!;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

function describeInput(name: string, input: Input) {
  if (name === "TodoWrite" && Array.isArray(input.todos)) {
    const mark = { completed: "☑", in_progress: "▸" } as Record<string, string>;
    return (input.todos as { content?: string; status?: string }[]).map(t => `${mark[t.status ?? ""] ?? "☐"} ${t.content ?? ""}`).join("\n");
  }
  return primaryInput(input) ?? (Object.keys(input).length ? JSON.stringify(input, null, 2) : "");
}

/** A call's command, file path, pattern, URL, query or description, whichever it has. */
export function primaryInput(input: Input) {
  const value = input.command ?? input.file_path ?? input.pattern ?? input.url ?? input.query ?? input.description;
  return typeof value === "string" ? value : null;
}

/** A tool result's text: a string, or the text of its content blocks. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c: { type?: string; text?: unknown }) => (c?.type === "text" && typeof c.text === "string" ? c.text : c?.type ? `[${c.type}]` : ""))
    .join("\n");
}

const contentOf = <T>(event: ClaudeEvent) => (event.message as { content?: T[] } | undefined)?.content ?? [];

/** The one line a Run's card shows for an event, following what it's doing; null for events that say nothing. */
export function lastLine(event: ClaudeEvent): string | null {
  switch (event.type) {
    case "system":
      return event.subtype === "init" ? `Session ${event.session_id} started${event.model ? ` (${event.model})` : ""}` : null;
    case "assistant": {
      const said = contentOf<Content>(event).flatMap(c => {
        if (c.type === "text" && c.text?.trim()) return [c.text.trim()];
        if (c.type !== "tool_use") return [];
        const value = primaryInput(c.input ?? {});
        return [`${c.name}${value === null ? "" : `: ${value}`}`];
      });
      return said.at(-1) ?? null;
    }
    case "result":
      return succeeded(event) ? String(event.result ?? "Finished.") : failureOf(event);
    default:
      return null;
  }
}

/** Whether a result event reports success. */
export const succeeded = (result: ClaudeEvent) => result.subtype === "success" && !result.is_error;

/** Why a result event says the Run failed. */
export const failureOf = (result: ClaudeEvent) =>
  typeof result.result === "string" && result.result ? result.result : `Claude stopped with ${result.subtype ?? "an error"}.`;
