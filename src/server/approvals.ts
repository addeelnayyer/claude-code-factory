// The Approval Broker: a tool call that isn't on its Run's Allowlist waits here until the user answers it, and so does a
// Question a Run asks with AskUserQuestion.
import type { Database } from "bun:sqlite";
import { addToAllowlist, allowlistOf, allows, asksAlways, patternFor, type AllowlistId } from "./allowlist.ts";
import { STARTED_SQL, type Approval } from "./board.ts";
import type { PermissionDecision, PermissionRequest } from "./claude/runner.ts";
import type { EventBus } from "./events.ts";
import { ASK_USER_QUESTION, parseAnswers, parseChoices, type Choice } from "./questions.ts";
import { refuse, type ChangeResult, type Refusal } from "./result.ts";
import { ownerColumns, ownerOf, type OwnerColumns, type RunOwner } from "./run-owner.ts";

export type Answer = "approve" | "deny";

export function parseAnswer(input: unknown): { decision: Answer } | { error: string } {
  const { decision } = (input ?? {}) as Record<string, unknown>;
  return decision === "approve" || decision === "deny" ? { decision } : { error: "Answer with approve or deny." };
}

const ALLOW: PermissionDecision = { behavior: "allow" };
const DENIED: PermissionDecision = { behavior: "deny", message: "The user denied this tool call." };
const CUT_SHORT: PermissionDecision = { behavior: "deny", message: "The user interrupted this turn." };
const OUTCOMES = { approve: { decision: "approved", reply: ALLOW }, deny: { decision: "denied", reply: DENIED } } as const;

const COLUMNS = `a.id, a.run_id AS runId, a.tool_name AS toolName, a.input, a.pattern, a.decision, a.requested_at AS requestedAt`;
type ApprovalRow = Omit<Approval, "input"> & { input: string };
const toApproval = ({ input, ...row }: ApprovalRow): Approval => ({ ...row, input: JSON.parse(input) });

/** Every request a Run made, oldest first. */
export const approvalsOf = (db: Database, runId: number) =>
  (db.query(`SELECT ${COLUMNS} FROM approval a WHERE run_id = ? ORDER BY id`).all(runId) as ApprovalRow[]).map(toApproval);

/** The unanswered requests of Runs still going, oldest first. */
export const pendingApprovals = (db: Database) =>
  (
    db
      .query(`SELECT ${COLUMNS} FROM approval a JOIN run r ON r.id = a.run_id WHERE a.decision IS NULL AND r.status IN ${STARTED_SQL} ORDER BY a.id`)
      .all() as ApprovalRow[]
  ).map(toApproval);

type Waiting = { runId: number; answer: (decision: PermissionDecision) => void };
/** A Run waiting on a Question, with the questions as asked. */
type Asking = Waiting & { choices: Choice[]; asked: unknown };

/** What answering an Approval, or answering or skipping a Question, did: whether its Run still waits on the user. */
export type Answered = ChangeResult<{ owner: RunOwner; stillWaiting: boolean }>;

/** `onAsked` hears of each new Approval or Question, once it's waiting on the user. */
export function createApprovals({ db, events, onAsked = () => {} }: { db: Database; events: EventBus; onAsked?: () => void }) {
  /** Answers for the requests that Runs in this process are waiting on, by approval ID. */
  const approving = new Map<number, Waiting>();
  /** Answers for the Questions that Runs in this process are waiting on, by Question ID, with the questions as asked. */
  const asking = new Map<number, Asking>();
  // Questions still pending from before the process started lost their Runs' Claude.
  db.query("UPDATE question SET outcome = 'abandoned' WHERE outcome = 'pending'").run();

  /** Stores a request to use `toolName`; `decision` is null until the user answers. */
  const insertApproval = (runId: number, toolName: string, input: Record<string, unknown>, decision: Approval["decision"] = null) =>
    (
      db
        .query("INSERT INTO approval (run_id, tool_name, input, pattern, decision, requested_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id")
        .get(runId, toolName, JSON.stringify(input), patternFor(toolName, input), decision, new Date().toISOString()) as { id: number }
    ).id;
  /** Stores a Question with its questions as asked; it's pending until answered, skipped or abandoned. */
  const insertQuestion = (runId: number, questions: unknown, outcome: "pending" | "abandoned" = "pending") =>
    (
      db
        .query("INSERT INTO question (run_id, questions, outcome, requested_at) VALUES (?, ?, ?, ?) RETURNING id")
        .get(runId, JSON.stringify(questions), outcome, new Date().toISOString()) as { id: number }
    ).id;

  const waitsOn = (runId: number, pending: Map<number, Waiting>) => [...pending.values()].some(w => w.runId === runId);

  /**
   * Sets a started Run's status from what it's waiting on: an answer wins over approval. A Run that has ended stays as it
   * is. Says whether the Run still waits on the user.
   */
  function updateStatus(runId: number): boolean {
    const status = waitsOn(runId, asking) ? "awaiting_answer" : waitsOn(runId, approving) ? "awaiting_approval" : "running";
    const run = db
      .query(`UPDATE run SET status = ? WHERE id = ? AND status IN ${STARTED_SQL} RETURNING ${ownerColumns()}`)
      .get(status, runId) as OwnerColumns | null;
    if (run) {
      events.publish({ type: "run.changed", data: { runId, ...ownerOf(run), status } });
      events.publish({ type: "board.changed", data: {} });
    }
    return status !== "running";
  }

  /** The Run asks the user a Question, and awaits an answer until they give one. */
  function askQuestion(runId: number, input: Record<string, unknown>): Promise<PermissionDecision> {
    const choices = parseChoices(input);
    if (!choices) return Promise.resolve({ behavior: "deny", message: `${ASK_USER_QUESTION} needs a list of questions, each with options.` });
    const id = insertQuestion(runId, input.questions);
    const decision = new Promise<PermissionDecision>(answer => asking.set(id, { runId, choices, asked: input.questions, answer }));
    updateStatus(runId);
    onAsked();
    return decision;
  }

  /**
   * Resolves a pending Question with what `decide` records and replies to Claude, unless `decide` refuses. Refuses a
   * Question that doesn't exist or whose Run no longer waits on it.
   */
  function resolveQuestion(id: number, decide: (pending: Asking) => PermissionDecision | Refusal): Answered {
    const row = db
      .query(`SELECT q.outcome, ${ownerColumns("r")} FROM question q JOIN run r ON r.id = q.run_id WHERE q.id = ?`)
      .get(id) as ({ outcome: string } & OwnerColumns) | null;
    if (!row) return refuse(404, "That Question doesn't exist.");
    if (row.outcome === "answered" || row.outcome === "skipped") return refuse(409, `That Question has already been ${row.outcome}.`);
    const pending = asking.get(id);
    if (row.outcome !== "pending" || !pending) return refuse(409, "That Run is no longer waiting for an answer.");
    const reply = decide(pending);
    if ("ok" in reply) return reply;

    asking.delete(id);
    const stillWaiting = updateStatus(pending.runId);
    pending.answer(reply);
    return { ok: true, owner: ownerOf(row), stillWaiting };
  }

  return {
    /** Whether any Run in this process is waiting on the user to answer an Approval or a Question. */
    waiting: () => approving.size + asking.size > 0,

    /**
     * A Question is always put to the user, whatever the Allowlist says. Otherwise, allows a call whose exact pattern the
     * Run's Allowlist gained since the Run started (Claude matches the rest), or the Run awaits approval until the user
     * answers.
     */
    ask(runId: number, allowlist: AllowlistId, { toolName, input }: PermissionRequest): Promise<PermissionDecision> {
      if (toolName === ASK_USER_QUESTION) return askQuestion(runId, input);
      const pattern = patternFor(toolName, input);
      if (!asksAlways(pattern) && allows(db, allowlist, pattern)) return Promise.resolve(ALLOW);

      const id = insertApproval(runId, toolName, input);
      const decision = new Promise<PermissionDecision>(answer => approving.set(id, { runId, answer }));
      updateStatus(runId);
      onAsked();
      return decision;
    },

    /**
     * Answers a request. Approve also adds its pattern to the Run's Allowlist, so later Runs using it don't ask, unless
     * it's for a tool a Run always puts to the user. Says whether the Run still waits on the user.
     */
    answer(id: number, decision: Answer): Answered {
      const row = db
        .query(`SELECT a.decision, a.pattern, r.bucket_id AS bucketId, ${ownerColumns("r")} FROM approval a JOIN run r ON r.id = a.run_id WHERE a.id = ?`)
        .get(id) as ({ decision: string | null; pattern: string; bucketId: number | null } & OwnerColumns) | null;
      if (!row) return refuse(404, "That request doesn't exist.");
      if (row.decision) return refuse(409, "That request has already been answered.");
      const pending = approving.get(id);
      if (!pending) return refuse(409, "That Run is no longer waiting for an answer.");

      approving.delete(id);
      const outcome = OUTCOMES[decision];
      const allowlist = allowlistOf(row);
      db.transaction(() => {
        db.query("UPDATE approval SET decision = ? WHERE id = ?").run(outcome.decision, id);
        if (decision === "approve" && allowlist !== null && !asksAlways(row.pattern)) addToAllowlist(db, allowlist, row.pattern);
      })();
      // Still waiting on another request: announcing it again shows that one in the Run's Sticky Notification.
      const stillWaiting = updateStatus(pending.runId);
      pending.answer(outcome.reply);
      return { ok: true, owner: ownerOf(row), stillWaiting };
    },

    /**
     * Answers a Question with `input`, each question's text mapped to the values the user picked (see parseAnswers).
     * Claude gets its questions back, as it asked them, with the answers. Says whether the Run still waits on the user.
     */
    answerQuestion(id: number, input: unknown): Answered {
      return resolveQuestion(id, pending => {
        const parsed = parseAnswers(pending.choices, input);
        if ("error" in parsed) return refuse(400, parsed.error);
        db.query("UPDATE question SET outcome = 'answered', answers = ? WHERE id = ?").run(JSON.stringify(parsed.answers), id);
        return { behavior: "allow", updatedInput: { questions: pending.asked, answers: parsed.answers } };
      });
    },

    /**
     * Skips a Question: Claude is told the user declined to answer, with their `note` if they left one, and to use its
     * best judgement. Says whether the Run still waits on the user.
     */
    skipQuestion(id: number, note: string | null): Answered {
      return resolveQuestion(id, () => {
        db.query("UPDATE question SET outcome = 'skipped', note = ? WHERE id = ?").run(note, id);
        return { behavior: "deny", message: `The user declined to answer.${note ? ` Their note: ${note}` : ""}\nUse your best judgement.` };
      });
    },

    /**
     * Records a request Claude made as a Now Nudge cut its turn short, an Approval or a Question, as abandoned, and denies
     * it without putting it to the user.
     */
    cutShort(runId: number, { toolName, input }: PermissionRequest): Promise<PermissionDecision> {
      if (toolName !== ASK_USER_QUESTION) insertApproval(runId, toolName, input, "abandoned");
      else if (parseChoices(input)) insertQuestion(runId, input.questions, "abandoned");
      return Promise.resolve(CUT_SHORT);
    },

    /** Denies the unanswered requests and Questions of a Run that has ended, so nothing is left waiting on them. */
    abandon(runId: number) {
      for (const pending of [approving, asking] as Map<number, Waiting>[]) {
        for (const [id, w] of pending) {
          if (w.runId !== runId) continue;
          pending.delete(id);
          w.answer(DENIED);
        }
      }
      db.query("UPDATE question SET outcome = 'abandoned' WHERE run_id = ? AND outcome = 'pending'").run(runId);
    },
  };
}
