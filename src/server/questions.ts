// Questions: what a Run asks the user mid-Run with Claude's AskUserQuestion tool. The Approval Broker holds the Run
// until the user answers; these are the rules for what a Question looks like and what counts as an answer.
import type { Database } from "bun:sqlite";
import { STARTED_SQL, type QuestionBrief } from "./board.ts";

/** The tool Claude asks the user with; a request for it makes a Question, never an Approval. */
export const ASK_USER_QUESTION = "AskUserQuestion";

/** One of a Question's choices, as AskUserQuestion asks it: a question with a few options, one or more of them to pick. */
export type Choice = {
  question: string;
  /** A short label for the question, shown as a chip. */
  header: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
};

/** The user's answers to a Question: each question's text mapped to the answer, as Claude gets it. */
export type Answers = Record<string, string>;

/** A Question the user hasn't answered yet, with the Work Item Run that asked it. */
export type PendingQuestion = {
  id: number;
  runId: number;
  /** As they were when the Run started. */
  pipelineName: string;
  bucketName: string;
  requestedAt: string;
  /** As AskUserQuestion asked them. */
  questions: Choice[];
  workItem: { id: number; type: string; title: string };
};

/** AskUserQuestion's questions, or null when its input doesn't have any. */
export function parseChoices(input: Record<string, unknown>): Choice[] | null {
  const { questions } = input;
  if (!Array.isArray(questions) || !questions.length) return null;
  const valid = questions.every(
    q =>
      typeof q?.question === "string" &&
      Array.isArray(q.options) &&
      q.options.every((o: { label?: unknown }) => typeof o?.label === "string"),
  );
  return valid
    ? questions.map(q => ({ question: q.question, header: String(q.header ?? ""), multiSelect: q.multiSelect === true, options: q.options }))
    : null;
}

/**
 * Checks the user's answers to `choices`, given as each question's text mapped to the values picked: offered labels or
 * Other text. Every question needs an answer, exactly one value when single-select and one or more when multi-select.
 * Answers with what Claude gets: each question's values, comma-joined.
 */
export function parseAnswers(choices: Choice[], input: unknown): { answers: Answers } | { error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Answer with each question's chosen options." };
  const given = input as Record<string, unknown>;
  const unasked = Object.keys(given).find(text => !choices.some(c => c.question === text));
  if (unasked !== undefined) return { error: `"${unasked}" isn't one of the Question's questions.` };

  const answers: Answers = {};
  for (const { question, multiSelect, options } of choices) {
    const values = given[question];
    if (values === undefined) return { error: `Answer "${question}".` };
    if (!Array.isArray(values) || !values.every(v => typeof v === "string")) return { error: `Answer "${question}" with a list of options.` };
    // An offered label is taken as it is; anything else is Other text.
    const picked = [...new Set(values.map(v => (options.some(o => o.label === v) ? v : v.trim())))];
    if (picked.some(v => !v)) return { error: `An Other answer to "${question}" needs some text.` };
    if (multiSelect ? !picked.length : picked.length !== 1) {
      return { error: multiSelect ? `Pick at least one answer to "${question}".` : `Pick exactly one answer to "${question}".` };
    }
    answers[question] = picked.join(", ");
  }
  return { answers };
}

/** A Skip's optional note to Claude: blank counts as none. */
export function parseSkip(input: unknown): { note: string | null } | { error: string } {
  const { note } = (input ?? {}) as { note?: unknown };
  if (note === undefined || note === null) return { note: null };
  return typeof note === "string" ? { note: note.trim() || null } : { error: "A note must be text." };
}

/** A Question a Run asked, with what became of it, as the Run's history keeps it. */
export type AskedQuestion = {
  id: number;
  requestedAt: string;
  /** As AskUserQuestion asked them. */
  questions: Choice[];
  /** Abandoned when its Run ended before the user answered. */
  outcome: "pending" | "answered" | "skipped" | "abandoned";
  /** What Claude got, once answered. */
  answers: Answers | null;
  /** The note the user left Claude when they skipped it, if any. */
  note: string | null;
};

type AskedRow = Omit<AskedQuestion, "questions" | "answers"> & { questions: string; answers: string | null };

/** The Questions the Run asked, oldest first. */
export const questionsOf = (db: Database, runId: number): AskedQuestion[] =>
  (
    db
      .query("SELECT id, requested_at AS requestedAt, questions, outcome, answers, note FROM question WHERE run_id = ? ORDER BY id")
      .all(runId) as AskedRow[]
  ).map(q => ({ ...q, questions: JSON.parse(q.questions), answers: q.answers === null ? null : JSON.parse(q.answers) }));

type PendingRow = Pick<PendingQuestion, "id" | "runId" | "pipelineName" | "bucketName" | "requestedAt"> & {
  questions: string;
  workItemId: number;
  type: string;
  title: string;
};

/** The unanswered Questions of Runs still going, oldest first. */
export function pendingQuestions(db: Database): PendingQuestion[] {
  const rows = db
    .query(
      `SELECT q.id, q.run_id AS runId, q.questions, q.requested_at AS requestedAt, r.pipeline_name AS pipelineName,
         r.bucket_name AS bucketName, w.id AS workItemId, w.type, w.title
       FROM question q JOIN run r ON r.id = q.run_id JOIN work_item w ON w.id = r.work_item_id
       WHERE q.outcome = 'pending' AND r.status IN ${STARTED_SQL}
       ORDER BY q.id`,
    )
    .all() as PendingRow[];
  return rows.map(({ workItemId, type, title, questions, ...q }) => ({
    ...q,
    workItem: { id: workItemId, type, title },
    questions: JSON.parse(questions),
  }));
}

/** What a Question with these choices shows of itself on its Run's card and in its Sticky Notification. */
export const briefOf = (choices: Choice[]): QuestionBrief => ({ text: choices[0]!.question, more: choices.length - 1 });

/** The Run's oldest pending Question, the one put to the user first, or null when it has none. */
export function askedBy(db: Database, runId: number): QuestionBrief | null {
  const row = db.query("SELECT questions FROM question WHERE run_id = ? AND outcome = 'pending' ORDER BY id LIMIT 1").get(runId) as {
    questions: string;
  } | null;
  return row && briefOf(JSON.parse(row.questions));
}
