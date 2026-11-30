// One in-process bus feeds the single SSE stream that carries board and Run events.
import type { RunStatus } from "./board.ts";
import type { ClaudeConnection } from "./claude-connection.ts";
import type { ClaudeEvent } from "./claude/runner.ts";
import type { RunOwner } from "./run-owner.ts";
import type { Nudge } from "./nudges.ts";
import type { RunTokens } from "./run-tokens.ts";
import type { TrackerConnection } from "./tracker-connection.ts";
import type { UsageLimit } from "./usage-limit.ts";

export type AppEvent =
  | { type: "backlog.refreshed"; data: { count: number } }
  /** Pipelines, Buckets or placements changed; clients reload the board. */
  | { type: "board.changed"; data: Record<string, never> }
  /**
   * A running Run received one event from Claude, already stored in its log; `line` is its last log line, if any, and
   * `tokens` the Run's tokens, when the event changed them.
   */
  | { type: "run.event"; data: { runId: number; seq: number; event: ClaudeEvent; line: string | null; tokens?: RunTokens } & RunOwner }
  /** A Run started or ended. */
  | { type: "run.changed"; data: { runId: number; status: RunStatus } & RunOwner }
  /** A Nudge was sent to a Run, Claude heard it, or its Run ended first; clients show it as it now is. */
  | { type: "nudge.changed"; data: { runId: number; nudge: Nudge } & RunOwner }
  /** A Run reported a new Usage Limit reading. */
  | { type: "usage-limit.changed"; data: UsageLimit }
  /** A call to a Tracker updated its Tracker Connection. */
  | { type: "tracker-connection.changed"; data: TrackerConnection }
  /** A check, or a Run, updated the Claude Connection. */
  | { type: "claude-connection.changed"; data: ClaudeConnection }
  /**
   * The user dealt with a Run's Work Item, or a Tracker Connection or the Claude Connection is Connected again: an open app
   * closes its Sticky Notification, which has this tag.
   */
  | { type: "notification.cleared"; data: { tag: string } };

type Listener = (event: AppEvent) => void;

export class EventBus {
  private listeners = new Set<Listener>();

  publish(event: AppEvent) {
    for (const listener of this.listeners) listener(event);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
