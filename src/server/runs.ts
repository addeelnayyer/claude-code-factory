// Runs: one Claude Code execution for one Work Item in one Prompt Bucket. A Run that finishes hands its Work Item on (ADR-0003).
import type { Database } from "bun:sqlite";
import { allowedTools, type AllowlistId } from "./allowlist.ts";
import { approvalsOf, type createApprovals } from "./approvals.ts";
import { checkDismiss, checkRetry, placementOf, renderPrompt, STARTED_SQL, type Approval, type Effort, type RunStatus } from "./board.ts";
import { ClaudeRunError, createRunInput, type ClaudeEvent, type ClaudeRunner, type RunSpec } from "./claude/runner.ts";
import type { EventBus } from "./events.ts";
import { GitError, uncommittedChanges } from "./git.ts";
import { createNudgeHold, insertNudge, markAllNotHeard, markHeard, markNotHeard, markWithdrawn, nudgeOf, nudgesOf, type Nudge, type NudgeState } from "./nudges.ts";
import { moveWorkItem, readBoard, refuseMissingWorkItem, workItemExists } from "./pipelines.ts";
import { questionsOf, type AskedQuestion } from "./questions.ts";
import { refuse, type ChangeResult } from "./result.ts";
import { failureOf, lastLine, succeeded } from "./transcript.ts";
import { ownerColumns, ownerKey, ownerOf, withOwner, type OwnerColumns, type RunOwner } from "./run-owner.ts";
import { addTokens, createTokenTally, TOKEN_COLUMNS, withTokens, type RunTokens, type TokenColumns } from "./run-tokens.ts";
import { readSettings } from "./settings.ts";
import { TRACKER_NAMES, TrackerError, type TrackerGateways, type WorkItemRef } from "./tracker.ts";
import { ensureWorkItemFolder } from "./work-item-folder.ts";

export type Run = RunOwner & {
  id: number;
  /** Null once the Bucket is deleted; the names are as they were when the Run started. */
  bucketId: number | null;
  pipelineName: string;
  bucketName: string;
  /** The rendered Prompt. */
  prompt: string;
  status: RunStatus;
  /** When it started running; while it's queued, when it was queued. */
  startedAt: string;
  endedAt: string | null;
  costUsd: number | null;
  /** The tokens it used: counted live while it runs, then Claude's own totals once it reports a result. Null until it starts. */
  tokens: RunTokens | null;
  /** Claude's result when it finished, or why it failed. */
  summary: string | null;
  sessionId: string | null;
  /** The Run this one Resumes, continuing its Claude conversation; null for one that started afresh. */
  resumesRunId: number | null;
  /** When its Bucket posted the result to the Work Item in its Tracker; null when it didn't (yet). */
  commentPostedAt: string | null;
  /** Why posting the result to the Tracker failed. */
  commentError: string | null;
};

export type RunWithLog = Run & { events: ClaudeEvent[]; approvals: Approval[]; questions: AskedQuestion[]; nudges: Nudge[] };

const COLUMNS = `id, ${ownerColumns()}, bucket_id AS bucketId, pipeline_name AS pipelineName, bucket_name AS bucketName,
  prompt, status, started_at AS startedAt, ended_at AS endedAt, cost_usd AS costUsd, summary, session_id AS sessionId,
  resumes_run_id AS resumesRunId, comment_posted_at AS commentPostedAt, comment_error AS commentError, ${TOKEN_COLUMNS}`;

type RunRow = Omit<Run, "tokens" | keyof RunOwner> & TokenColumns & OwnerColumns;
const toRun = (row: RunRow): Run => withOwner(withTokens(row));

/** What a Work Item's Runs have taken so far, across the Runs that have started. */
export type WorkItemTotals = {
  /** When its first Run started. */
  firstStartedAt: string;
  /** The sum of its Runs' durations, an active Run counting up to now, so time between Runs doesn't count. */
  durationMs: number;
  tokens: RunTokens;
  /** The summed API-equivalent costs of the Runs that reported one. */
  costUsd: number | null;
  runCount: number;
};

/** A Work Item's Runs across Buckets, oldest first, without their logs, and their totals. */
export type WorkItemRuns = { runs: Run[]; totals: WorkItemTotals | null };

/** The Work Item's Runs and their totals. Null when there's no such Work Item. */
export function listRuns(db: Database, workItemId: number): WorkItemRuns | null {
  if (!workItemExists(db, workItemId)) return null;
  const runs = (db.query(`SELECT ${COLUMNS} FROM run WHERE work_item_id = ? ORDER BY id`).all(workItemId) as RunRow[]).map(toRun);
  return { runs, totals: totalsOf(runs) };
}

/** The totals of the Runs that have started (a queued one hasn't), or null when none has. */
function totalsOf(runs: Run[]): WorkItemTotals | null {
  const started = runs.filter(r => r.status !== "queued");
  if (!started.length) return null;
  const at = Date.now();
  let tokens: RunTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  let durationMs = 0;
  let costUsd: number | null = null;
  let firstStartedAt = started[0]!.startedAt;
  for (const run of started) {
    durationMs += (run.endedAt ? Date.parse(run.endedAt) : at) - Date.parse(run.startedAt);
    if (run.costUsd !== null) costUsd = (costUsd ?? 0) + run.costUsd;
    if (run.tokens) tokens = addTokens(tokens, run.tokens);
    if (run.startedAt < firstStartedAt) firstStartedAt = run.startedAt; // ISO times sort as they read
  }
  return { firstStartedAt, durationMs, tokens, costUsd, runCount: started.length };
}

/** One Run with its full event log, or null when there's none with that ID. */
export function readRun(db: Database, id: number): RunWithLog | null {
  const row = db.query(`SELECT ${COLUMNS} FROM run WHERE id = ?`).get(id) as RunRow | null;
  if (!row) return null;
  const run = toRun(row);
  const events = db.query("SELECT event FROM run_event WHERE run_id = ? ORDER BY seq").all(id) as { event: string }[];
  return { ...run, events: events.map(e => JSON.parse(e.event)), approvals: approvalsOf(db, id), questions: questionsOf(db, id), nudges: nudgesOf(db, id) };
}

/**
 * Dismisses the Run, a Work Item's latest, which finished in its Pipeline's last Bucket: it leaves the Inbox, and its Work
 * Item stays in that Bucket. Dismissing it again changes nothing.
 */
export function dismissRun(db: Database, id: number): ChangeResult<{ workItemId: number }> {
  const run = db.query("SELECT work_item_id AS workItemId FROM run WHERE id = ?").get(id) as { workItemId: number } | null;
  if (!run) return refuse(404, RUN_NOT_FOUND);
  const blocked = checkDismiss(readBoard(db), id);
  if (blocked) return refuse(409, blocked);
  db.query("UPDATE run SET dismissed_at = COALESCE(dismissed_at, ?) WHERE id = ?").run(new Date().toISOString(), id);
  return { ok: true, workItemId: run.workItemId };
}

export const RUN_NOT_FOUND = "That Run doesn't exist.";

/** The fixed instruction added to every Run's system prompt. */
export const artifactsInstruction = (artifacts: string) =>
  `Write any artifacts you create (screenshots, reports, logs and other files that aren't part of the code change) ` +
  `only to the folder ${artifacts}, never anywhere else.`;


export const INTERRUPTED = "The orchestrator stopped while this Run was active. Retry to run it again.";
export const STOPPED = "Stopped.";
export const STOPPED_DIRTY = "Stopped, leaving uncommitted changes. Discard them or commit them as WIP.";

/** The comment a Bucket that posts results adds for a finished Run. */
export const resultComment = (run: { pipelineName: string; bucketName: string }, result: string) =>
  `**Claude Code · ${run.pipelineName} › ${run.bucketName}**\n\n${result}`;

type RunsDeps = {
  db: Database;
  trackers: TrackerGateways;
  claude: ClaudeRunner;
  events: EventBus;
  approvals: ReturnType<typeof createApprovals>;
  /** Called once a Run has finished, unless the user asked to Stop it, so its Work Item can advance. */
  onFinished: (workItemId: number) => void;
  /** Holds new Runs while Claude can't sign in, and hears how each Run went with Claude. */
  claudeConnection?: { holding(): boolean; observeRun(failure: string | null): void };
};

export function createRuns({ db, trackers, claude, events, approvals, onFinished, claudeConnection }: RunsDeps) {
  // A Run that had started when the orchestrator last stopped has lost its Claude process. Queued Runs still wait their turn.
  const interrupted = db
    .query(`UPDATE run SET status = 'interrupted', ended_at = ?, summary = ? WHERE status IN ${STARTED_SQL} RETURNING id, ${ownerColumns()}`)
    .all(now(), INTERRUPTED) as ({ id: number } & OwnerColumns)[];
  markAllNotHeard(db); // nor will their waiting Nudges be heard; no client is connected yet to tell
  for (const { id, ...owner } of interrupted) events.publish({ type: "run.changed", data: { runId: id, ...ownerOf(owner), status: "interrupted" } });
  /** Each owner's started Run (there's at most one), how to stop it and, for a Work Item's, how to Nudge it, by ownerKey. */
  const active = new Map<string, ActiveRun>();
  /** Tells open Transcripts how the Run's Nudge now is. */
  const published = (runId: number, owner: RunOwner, nudge: Nudge) => {
    events.publish({ type: "nudge.changed", data: { runId, ...owner, nudge } });
    return nudge;
  };
  startQueued();

  /** Queues a Run for the Work Item in `bucketId`, with the Bucket's current Prompt. Call inside a transaction. */
  function insertRun(workItemId: number, bucketId: number): number {
    const source = db
      .query(
        `SELECT w.url, b.name AS bucketName, b.prompt, p.name AS pipelineName
         FROM work_item w, bucket b JOIN pipeline p ON p.id = b.pipeline_id WHERE w.id = ? AND b.id = ?`,
      )
      .get(workItemId, bucketId) as { url: string; bucketName: string; prompt: string; pipelineName: string };
    const row = db
      .query(
        `INSERT INTO run (work_item_id, bucket_id, pipeline_name, bucket_name, prompt, status, started_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?) RETURNING id`,
      )
      .get(workItemId, bucketId, source.pipelineName, source.bucketName, renderPrompt(source.prompt, source), now()) as { id: number };
    return row.id;
  }


  /** Queues a Run with `insert` (in one transaction), then starts it if the Run Limit allows. */
  function start(owner: RunOwner, insert: () => ChangeResult<{ runId: number }>): ChangeResult<{ runId: number }> {
    const result = db.transaction(insert)();
    if (result.ok) {
      events.publish({ type: "run.changed", data: { runId: result.runId, ...owner, status: "queued" } });
      startQueued();
    }
    return result;
  }

  /**
   * Starts queued Runs, oldest first, in the slots free under the Run Limit. Each runs in the background. One whose Work Item
   * still has a started Run waits for that to end. None start while the Claude Connection isn't Connected.
   */
  function startQueued() {
    if (claudeConnection?.holding()) return;
    const { running } = db.query(`SELECT COUNT(*) AS running FROM run WHERE status IN ${STARTED_SQL}`).get() as { running: number };
    const free = readSettings(db).runLimit - running;
    if (free <= 0) return;
    const started = db
      .query(
        `UPDATE run SET status = 'running', started_at = ?, input_tokens = 0, output_tokens = 0, cache_read_tokens = 0, cache_write_tokens = 0
         WHERE id IN (SELECT q.id FROM run q WHERE q.status = 'queued' AND NOT EXISTS (
             SELECT 1 FROM run s WHERE s.status IN ${STARTED_SQL}
               AND (s.work_item_id = q.work_item_id))
           ORDER BY q.resumed_automatically DESC, q.id LIMIT ?) RETURNING id, ${ownerColumns()}`,
      )
      .all(now(), free) as ({ id: number } & OwnerColumns)[];
    for (const { id, ...columns } of started.sort((a, b) => a.id - b.id)) {
      const owner = ownerOf(columns);
      const key = ownerKey(owner);
      const entry: ActiveRun = { runId: id, stop: new AbortController(), nudges: null };
      active.set(key, entry);
      events.publish({ type: "run.changed", data: { runId: id, ...owner, status: "running" } });
      execute(id, owner, entry)
        .catch(e => console.error(`Run ${id} crashed:`, e))
        .finally(() => active.get(key) === entry && active.delete(key));
    }
  }

  async function execute(runId: number, owner: RunOwner, entry: ActiveRun) {
    const { signal } = entry.stop;
    let result: ClaudeEvent | null = null;
    let job: Job | null = null;
    /** Undoes what readying the job left on disk, before the Run is seen to end. Never throws. */
    const release = () => job?.release?.().catch(e => console.error(`Run ${runId} couldn't clean up after itself:`, e));
    const input = createRunInput();
    let seq = 0;
    let closed = false;
    /** Ends Claude's input: nothing more will be said to it, so no Nudge can be sent. */
    const close = () => {
      closed = true;
      input.end();
    };
    const hold = createNudgeHold((waiting, writeAs) => {
      const nudge = published(runId, owner, markHeard(db, waiting.id));
      input.send({ text: nudge.text, timing: writeAs });
      return nudge;
    });
    // A stopping Claude hears nothing more, so what still waits ends up not heard.
    signal.addEventListener(
      "abort",
      () => {
        hold.stop();
        close();
      },
      { once: true },
    );
    if (owner.workItemId !== undefined) {
      entry.nudges = {
        send(text, timing) {
          if (closed) return null;
          const nudge = published(runId, owner, insertNudge(db, runId, text, timing, seq ? seq - 1 : null));
          return hold.send(nudge);
        },
        withdraw: hold.withdraw,
      };
    }
    try {
      job = await workItemJob(runId, owner.workItemId);
      const { allowlist } = job;
      if (!signal.aborted) {
        hold.started();
        const stream = claude.run(
          { ...job.spec, input: input.messages, askPermission: request => (hold.interrupting() ? approvals.cutShort(runId, request) : approvals.ask(runId, allowlist, request)) },
          { signal }, // a stopped Claude ends the stream without an error
        );
        const followTokens = createTokenTally();
        for await (const event of stream) {
          record(runId, owner, seq++, event, followTokens(event));
          hold.follow(event);
          if (event.type !== "result") continue;
          result = event; // the Run's result is Claude's last, whose cost is the running total of all its turns
          if (succeeded(event)) claudeConnection?.observeRun(null);
          // Claude carries on with what it hears now; once it has nothing more to hear, it exits.
          if (!hold.turnEnded()) close();
        }
      }
      // Claude may have finished before the Stop reached it.
      if (signal.aborted && !(result && succeeded(result))) {
        await release();
        return await endStopped(runId, owner, job.stoppedIn, result);
      }
      if (!result) throw new ClaudeRunError("Claude exited without reporting a result.");
      if (!succeeded(result)) throw new ClaudeRunError(failureOf(result));
      await release();
      await job.finish(result, signal.aborted);
    } catch (e) {
      const expected = e instanceof GitError || e instanceof ClaudeRunError || e instanceof RunFailure;
      // A failure Claude reported explains more than its exit code does.
      const summary =
        result && !succeeded(result)
          ? failureOf(result)
          : expected
            ? (e as Error).message
            : `The orchestrator hit an error running this Run: ${(e as Error).message}`;
      if (!(e instanceof GitError || e instanceof RunFailure)) claudeConnection?.observeRun(summary);
      await release();
      // Queued first, so no other Run takes the slot this one frees.
      end(runId, owner, "failed", summary, result);
      if (!expected) throw e;
    } finally {
      close(); // however the Run ended
    }
  }

  /** Readies a Work Item's Run in its Work Item Folder, continuing the conversation of its last finished step. */
  async function workItemJob(runId: number, workItemId: number): Promise<Job> {
    const ctx = db
      .query(
        `SELECT r.prompt, r.bucket_id AS bucketId, r.pipeline_name AS pipelineName, r.bucket_name AS bucketName, w.title,
           w.tracker, w.scope, w.project, w.number,
           b.model, b.effort, b.post_result AS postResult,
           rb.local_path AS localPath, rb.base_branch AS baseBranch, rb.worktree_root AS worktreeRoot
         FROM run r JOIN work_item w ON w.id = r.work_item_id JOIN bucket b ON b.id = r.bucket_id
         JOIN pipeline p ON p.id = b.pipeline_id JOIN repo_binding rb ON rb.id = p.repo_binding_id WHERE r.id = ?`,
      )
      .get(runId) as RunContext | null;
    if (!ctx) throw new Error("its Bucket, Pipeline or Repo Binding is gone.");
    const folder = await ensureWorkItemFolder(db, ctx, { id: workItemId, tracker: ctx.tracker, number: ctx.number, title: ctx.title });
    const resume = db
      .query("SELECT session_id FROM run WHERE work_item_id = ? AND status = 'finished' AND session_id IS NOT NULL ORDER BY id DESC LIMIT 1")
      .get(workItemId) as { session_id: string } | null;
    return {
      spec: {
        cwd: folder.worktree,
        prompt: ctx.prompt,
        systemPrompt: artifactsInstruction(folder.artifacts),
        resumeSessionId: resume?.session_id ?? null,
        model: ctx.model,
        effort: ctx.effort,
        allowedTools: allowedTools(db, ctx.bucketId),
      },
      allowlist: ctx.bucketId,
      stoppedIn: folder.worktree,
      finish(result, stopped) {
        const summary = String(result.result ?? "");
        end(runId, { workItemId }, "finished", summary, result);
        if (!stopped) onFinished(workItemId);
        if (ctx.postResult) postResult(runId, workItemId, ctx, summary).catch(e => console.error(`Run ${runId} couldn't record its comment:`, e));
      },
    };
  }


  /** Posts a finished Run's result to its Work Item as a comment in its Tracker, recording when it did or why it couldn't. */
  async function postResult(runId: number, workItemId: number, ctx: RunContext, summary: string) {
    let error: string | null = null;
    try {
      await trackers[ctx.tracker].addComment(ctx, resultComment(ctx, summary));
    } catch (e) {
      if (!(e instanceof TrackerError)) console.error(`Run ${runId} couldn't post its result:`, e);
      error = `Couldn't post the result to ${TRACKER_NAMES[ctx.tracker]}: ${(e as Error).message}`;
    }
    // The Work Item may have been cleaned up meanwhile, taking the Run with it; then this changes nothing.
    db.query("UPDATE run SET comment_posted_at = ?, comment_error = ? WHERE id = ?").run(error ? null : now(), error, runId);
    events.publish({ type: "run.changed", data: { runId, workItemId, status: "finished" } });
  }

  /** Stores one event from Claude, with the Run's `tokens` when the event changed them. */
  function record(runId: number, owner: RunOwner, seq: number, event: ClaudeEvent, tokens: RunTokens | null) {
    const line = lastLine(event);
    const sessionId = typeof event.session_id === "string" ? event.session_id : null;
    db.transaction(() => {
      db.query("INSERT INTO run_event (run_id, seq, event) VALUES (?, ?, ?)").run(runId, seq, JSON.stringify(event));
      if (line !== null || sessionId !== null) {
        db.query("UPDATE run SET session_id = COALESCE(?, session_id), last_line = COALESCE(?, last_line) WHERE id = ?").run(sessionId, line, runId);
      }
      if (tokens) {
        db.query("UPDATE run SET input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ? WHERE id = ?")
          .run(tokens.input, tokens.output, tokens.cacheRead, tokens.cacheWrite, runId);
      }
    })();
    events.publish({ type: "run.event", data: { runId, ...owner, seq, event, line, ...(tokens && { tokens }) } });
  }

  /** Ends a Run that Claude has exited from after Stop; uncommitted changes in its worktree lock the Work Item. */
  async function endStopped(runId: number, owner: RunOwner, worktree: string | null, result: ClaudeEvent | null) {
    // A worktree git can't read might hold changes, so it locks the Work Item too.
    const dirty = worktree !== null && (await uncommittedChanges(worktree).then(files => files.length > 0, () => true));
    const summary = dirty ? STOPPED_DIRTY : STOPPED;
    end(runId, owner, "stopped", summary, result, dirty);
  }

  function end(runId: number, owner: RunOwner, status: RunStatus, summary: string, result: ClaudeEvent | null, dirty = false) {
    approvals.abandon(runId); // first, so a late answer can't mark the Run running again
    const cost = typeof result?.total_cost_usd === "number" ? result.total_cost_usd : null;
    db.query(
      `UPDATE run SET status = ?1, ended_at = ?2, summary = ?3, cost_usd = ?4, dirty = ?6,
         last_line = CASE WHEN ?1 IN ('failed', 'stopped') THEN ?3 ELSE last_line END WHERE id = ?5`,
    ).run(status, now(), summary, cost, runId, dirty ? 1 : 0);
    // A Run that ended without finishing never hears what still waits; a finished one has heard everything.
    for (const nudge of markNotHeard(db, runId)) published(runId, owner, nudge);
    events.publish({ type: "run.changed", data: { runId, ...owner, status } });
    startQueued();
    events.publish({ type: "board.changed", data: {} });
  }

  return {
    /** Starts queued Runs that now fit under the Run Limit, such as after it's raised. */
    startQueued,

    /** Moves the Work Item into a Prompt Bucket, if the Board's rules allow it, and queues that Bucket's Run. */
    move(workItemId: number, bucketId: number): ChangeResult<{ runId: number }> {
      return start({ workItemId }, () => {
        const moved = moveWorkItem(db, workItemId, bucketId);
        return moved.ok ? { ok: true, runId: insertRun(workItemId, bucketId) } : moved;
      });
    },

    /** Queues the Work Item's current Bucket to run again, with the Bucket's current Prompt. */
    retry(workItemId: number): ChangeResult<{ runId: number }> {
      return start({ workItemId }, () => {
        const missing = refuseMissingWorkItem(db, workItemId);
        if (missing) return missing;
        const board = readBoard(db);
        const blocked = checkRetry(board, workItemId);
        if (blocked) return refuse(409, blocked);
        const { pipeline, index } = placementOf(board, workItemId)!;
        return { ok: true, runId: insertRun(workItemId, pipeline.buckets[index]!.id) };
      });
    },


    /** Sends a Nudge to the Work Item's running Run. */
    nudge(workItemId: number, text: string, timing: Nudge["timing"]): ChangeResult<{ nudge: Nudge }> {
      const missing = refuseMissingWorkItem(db, workItemId);
      if (missing) return missing;
      if (!placementOf(readBoard(db), workItemId)) return refuse(409, `#${workItemId} isn't in a Pipeline.`);
      const latest = db.query("SELECT status FROM run WHERE work_item_id = ? ORDER BY id DESC LIMIT 1").get(workItemId) as { status: RunStatus } | null;
      const waitingOn = latest && NOT_NUDGEABLE[latest.status];
      if (waitingOn) return refuse(409, `#${workItemId}'s Run ${waitingOn}`);
      const run = latest?.status === "running" ? active.get(ownerKey({ workItemId })) : undefined;
      if (!run?.nudges) return refuse(409, `#${workItemId} has no Run in progress.`);
      const nudge = run.nudges.send(text, timing);
      if (nudge) return { ok: true, nudge };
      return refuse(409, `#${workItemId}'s Run is ${run.stop.signal.aborted ? "stopping" : "finishing"}, so it can't be Nudged.`);
    },

    /** Withdraws a Nudge sent to one of the Work Item's Runs, so Claude never hears it. Only a waiting one can be. */
    withdrawNudge(workItemId: number, nudgeId: number): ChangeResult<{ nudge: Nudge }> {
      const missing = refuseMissingWorkItem(db, workItemId);
      if (missing) return missing;
      const found = nudgeOf(db, workItemId, nudgeId);
      if (!found) return refuse(404, `#${workItemId} has no Nudge ${nudgeId}.`);
      if (found.state !== "waiting") return refuse(409, `#${workItemId}'s Nudge ${NOT_WITHDRAWABLE[found.state]}`);
      active.get(ownerKey({ workItemId }))?.nudges?.withdraw(nudgeId); // a no-op for a Run that never held it
      const nudge = markWithdrawn(db, nudgeId);
      return { ok: true, nudge: published(nudge.runId, { workItemId }, nudge) };
    },

    /** Asks Claude to stop the Work Item's active Run. The Run stays active until Claude has exited. */
    stop(workItemId: number): ChangeResult<{ runId: number }> {
      const missing = refuseMissingWorkItem(db, workItemId);
      if (missing) return missing;
      const run = active.get(ownerKey({ workItemId }));
      if (!run) return refuse(409, `#${workItemId} has no Run in progress.`);
      run.stop.abort();
      return { ok: true, runId: run.runId };
    },
  };
}

/**
 * A started Run: how to stop it, how to send it a Nudge, which gives null once it can no longer hear,
 * and how to drop one the user withdrew.
 */
type ActiveRun = {
  runId: number;
  stop: AbortController;
  nudges: { send(text: string, timing: Nudge["timing"]): Nudge | null; withdraw(nudgeId: number): void } | null;
};

/** Why a Nudge that isn't waiting can't be withdrawn. */
const NOT_WITHDRAWABLE: Record<Exclude<NudgeState, "waiting">, string> = {
  heard: "has already been heard by Claude, so it can't be withdrawn.",
  withdrawn: "is already withdrawn.",
  not_heard: "wasn't heard before its Run ended, so it can't be withdrawn.",
};

/** Why a Run that is active but not running can't be Nudged. */
const NOT_NUDGEABLE: Partial<Record<RunStatus, string>> = {
  queued: "is waiting for a free slot, so it can't be Nudged yet.",
  awaiting_approval: "is awaiting approval. Answer it first.",
  awaiting_answer: "is awaiting an answer. Answer it first.",
};

type RunContext = WorkItemRef & {
  prompt: string;
  bucketId: number;
  pipelineName: string;
  bucketName: string;
  title: string;
  model: string | null;
  effort: Effort | null;
  postResult: 0 | 1;
  localPath: string;
  baseBranch: string;
  worktreeRoot: string;
};


/** How one kind of Run runs: what Claude is given, and how the Run ends once Claude has succeeded. */
type Job = {
  spec: Omit<RunSpec, "askPermission">;
  /** Where Approve adds a tool. */
  allowlist: AllowlistId;
  /** The worktree to check for changes a stopped Run left; null when its Run changes none. */
  stoppedIn: string | null;
  /** Undoes what readying the Run left on disk; called before the Run ends, however it ends. */
  release?(): Promise<void>;
  /** Ends the Run with Claude's successful result, which came even though the user asked to Stop when `stopped`. */
  finish(result: ClaudeEvent, stopped: boolean): void | Promise<void>;
};

/** A Run that can't go on, for a reason it records as its failure. */
class RunFailure extends Error {}


const now = () => new Date().toISOString();
