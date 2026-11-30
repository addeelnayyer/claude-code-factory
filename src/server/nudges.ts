// Nudges: what the user tells a running Work Item Run mid-Run (ADR-0006). The board holds a Next Nudge until no tool call
// is under way, or the turn ends, and only then writes it to Claude, which is what makes it heard. A Now Nudge is written
// at once, interrupting the turn under way.
import type { Database } from "bun:sqlite";
import type { ClaudeEvent } from "./claude/runner.ts";

export type NudgeState = "waiting" | "heard" | "withdrawn" | "not_heard";

export type Nudge = {
  id: number;
  runId: number;
  text: string;
  timing: "next" | "now";
  state: NudgeState;
  sentAt: string;
  /** The seq of the Run's event it was sent after, which the Transcript shows it after; null when sent before any. */
  afterSeq: number | null;
};

const COLUMNS = "id, run_id AS runId, text, timing, state, sent_at AS sentAt, after_seq AS afterSeq";

/** Every Nudge sent to the Run, oldest first. */
export const nudgesOf = (db: Database, runId: number) => db.query(`SELECT ${COLUMNS} FROM nudge WHERE run_id = ? ORDER BY id`).all(runId) as Nudge[];

/** Stores a waiting Nudge sent to the Run after event `afterSeq`. */
export const insertNudge = (db: Database, runId: number, text: string, timing: Nudge["timing"], afterSeq: number | null) =>
  db
    .query(`INSERT INTO nudge (run_id, text, timing, state, sent_at, after_seq) VALUES (?, ?, ?, 'waiting', ?, ?) RETURNING ${COLUMNS}`)
    .get(runId, text, timing, new Date().toISOString(), afterSeq) as Nudge;

/** Marks the Nudge heard. */
export const markHeard = (db: Database, id: number) => db.query(`UPDATE nudge SET state = 'heard' WHERE id = ? RETURNING ${COLUMNS}`).get(id) as Nudge;

/** The Nudge with this id sent to one of the Work Item's Runs, or null. */
export const nudgeOf = (db: Database, workItemId: number, id: number) =>
  db
    .query(`SELECT ${COLUMNS} FROM nudge WHERE id = ? AND run_id IN (SELECT id FROM run WHERE work_item_id = ?)`)
    .get(id, workItemId) as Nudge | null;

/** Marks the Nudge withdrawn. */
export const markWithdrawn = (db: Database, id: number) =>
  db.query(`UPDATE nudge SET state = 'withdrawn' WHERE id = ? RETURNING ${COLUMNS}`).get(id) as Nudge;

/** Marks the Run's still-waiting Nudges not heard, as it ended before Claude heard them, and returns them. */
export const markNotHeard = (db: Database, runId: number) =>
  db.query(`UPDATE nudge SET state = 'not_heard' WHERE state = 'waiting' AND run_id = ? RETURNING ${COLUMNS}`).all(runId) as Nudge[];

/** Marks every waiting Nudge not heard. Only for startup, when no Run is active, so each one's Run was interrupted. */
export const markAllNotHeard = (db: Database) => db.query("UPDATE nudge SET state = 'not_heard' WHERE state = 'waiting'").run();

/** A Nudge as the user sends it: its text, trimmed, and its timing. */
export function parseNudge(input: unknown): { text: string; timing: Nudge["timing"] } | { error: string } {
  const { text, timing } = (input ?? {}) as Record<string, unknown>;
  if (typeof text !== "string" || !text.trim()) return { error: "Write what to tell Claude." };
  if (timing !== "next" && timing !== "now") return { error: "Send it Next or Now." };
  return { text: text.trim(), timing };
}

/**
 * Holds a Run's Next Nudges until Claude has `started`, and while any tool call it made is under way (called, with no
 * result yet), then `hear`s them in the order sent. A Now Nudge is heard as soon as Claude has started, ahead of any
 * Next one still waiting, and is written as `now`, interrupting the turn under way; one sent before Claude started has
 * no turn to interrupt, so it's written as `next`. `hear` returns the Nudge once heard. Feed it each of the Run's events
 * with `follow`.
 */
export function createNudgeHold(hear: (nudge: Nudge, writeAs: Nudge["timing"]) => Nudge) {
  let started = false;
  let stopped = false;
  const underWay = new Set<string>();
  let waiting: Nudge[] = [];
  /** Whether a Now Nudge has interrupted the turn under way since Claude's last result. */
  let interrupted = false;
  /** Hears every waiting Nudge, returning them as heard. */
  const release = () => {
    if (stopped) return [];
    const released = waiting;
    waiting = [];
    return released.map(nudge => hear(nudge, "next"));
  };
  const releaseIfIdle = () => (started && !underWay.size ? release() : []);
  return {
    /** Whether a Now Nudge is cutting the turn under way short. */
    interrupting: () => interrupted,
    /** Claude is starting, so it hears what waits from now on. */
    started() {
      started = true;
      releaseIfIdle();
    },
    /** Claude is stopping, so it hears nothing more: what waits stays waiting. */
    stop() {
      stopped = true;
    },
    /** Holds or hears the Nudge, and returns it as it then stands. */
    send(nudge: Nudge): Nudge {
      if (nudge.timing === "now" && started && !stopped) {
        interrupted = true;
        return hear(nudge, "now");
      }
      waiting.push(nudge);
      return releaseIfIdle().find(n => n.id === nudge.id) ?? nudge;
    },
    /** The user withdrew the Nudge, so it's never heard. */
    withdraw(id: number) {
      waiting = waiting.filter(n => n.id !== id);
    },
    /** Tracks the calls under way from one event; a subagent's own calls are under its call. */
    follow(event: ClaudeEvent) {
      if (event.parent_tool_use_id) return;
      const content = (event.message as { content?: unknown } | undefined)?.content;
      if (!Array.isArray(content)) return;
      for (const c of content as { type?: string; id?: string; tool_use_id?: string }[]) {
        if (event.type === "assistant" && c.type === "tool_use" && c.id) underWay.add(c.id);
        if (event.type === "user" && c.type === "tool_result" && c.tool_use_id) underWay.delete(c.tool_use_id);
      }
      releaseIfIdle();
    },
    /**
     * The turn ended: nothing is under way, and every waiting Nudge is heard. Says whether Claude carries on: it has a Now
     * Nudge to answer, whether the Nudge cut the turn short or the turn ended first, or it heard a waiting Nudge.
     */
    turnEnded() {
      underWay.clear();
      const carriesOn = release().length > 0 || interrupted;
      interrupted = false;
      return carriesOn;
    },
  };
}
