// Sticky Notifications: pushed to every subscribed browser when a Run needs the user, one per Work Item, and closed by the open app once the user deals with it; and one when a Tracker
// Connection or the Claude Connection is lost, closed once it's back.
import type { Database } from "bun:sqlite";
import { STARTED_STATUSES, type RunStatus } from "./board.ts";
import type { ClaudeConnection } from "./claude-connection.ts";
import type { AppEvent, EventBus } from "./events.ts";
import { titleFor } from "./instance.ts";
import type { PushMessage, PushSender, PushSubscription } from "./push/sender.ts";
import { askedBy } from "./questions.ts";
import { ownerKey, ownerWhere, type RunOwner } from "./run-owner.ts";
import { CONDITION_LABELS, type TrackerConnection } from "./tracker-connection.ts";
import { TRACKER_NAMES, type Tracker } from "./tracker.ts";

export const NOT_A_SUBSCRIPTION = "That isn't a Web Push subscription.";

export function parseSubscription(input: unknown): PushSubscription | { error: string } {
  const { endpoint, keys } = (input ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
  if (!text(endpoint) || !URL.canParse(endpoint) || !new URL(endpoint).protocol.startsWith("https")) return { error: NOT_A_SUBSCRIPTION };
  if (!text(keys?.p256dh) || !text(keys.auth)) return { error: NOT_A_SUBSCRIPTION };
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** The notification tag: the OS shows at most one notification per tag, so each Run owner has at most one. */
const tagOf = ownerKey;

const trackerTagOf = (tracker: Tracker) => `tracker-${tracker}`;

const CLAUDE_TAG = "claude";

/** Longest failure summary or question shown; the drawer or the Question dialog has the rest. */
const MAX_TEXT = 200;
const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text);

export function createStickyNotifications({ db, push, events, instanceName }: { db: Database; push: PushSender; events: EventBus; instanceName?: string }) {
  /** Runs the user asked to Stop: whatever they end with, the user has already dealt with them. */
  const stopped = new Set<number>();
  /** Trackers whose lost connection has a notification on screen. */
  const lost = new Set<Tracker>();
  /** Whether the lost Claude Connection has a notification on screen. */
  let claudeLost = false;

  /** Sends to every subscription, forgetting those the push service says are gone. Failures are only logged. */
  function deliver(message: PushMessage) {
    const subscriptions = db.query("SELECT endpoint, p256dh, auth FROM push_subscription").all() as { endpoint: string; p256dh: string; auth: string }[];
    for (const { endpoint, p256dh, auth } of subscriptions) {
      push.send({ endpoint, keys: { p256dh, auth } }, message).then(
        result => result === "gone" && db.query("DELETE FROM push_subscription WHERE endpoint = ?").run(endpoint),
        e => console.error(`Couldn't push to ${endpoint}:`, e),
      );
    }
  }

  /** Shows the owner's notification, replacing the one on screen for it, if any. */
  function notify(owner: RunOwner, body: string) {
    const heading = headingOf(owner);
    if (!heading) return;
    db.query("INSERT OR IGNORE INTO sticky_notification (work_item_id) VALUES (?)").run(owner.workItemId);
    deliver({
      title: titleFor(instanceName, heading.title),
      options: { tag: tagOf(owner), body, requireInteraction: true, data: { url: heading.url } },
    });
  }

  /** What the owner's notification is titled and opens: the Work Item on the board. Null when its Work Item is gone. */
  function headingOf({ workItemId }: RunOwner): { title: string; url: string } | null {
    const item = db.query("SELECT title FROM work_item WHERE id = ?").get(workItemId) as { title: string } | null;
    return item && { title: `#${workItemId} ${item.title}`, url: `/#/work-item/${workItemId}` };
  }

  /**
   * The notice for what the Run needs from the user, or null when it needs nothing. A finished Run needs nothing: its
   * Work Item advances, or the advance tells the user why it couldn't.
   */
  function noticeFor(runId: number, status: RunStatus): string | null {
    const run = db.query("SELECT bucket_name AS bucket, summary FROM run WHERE id = ?").get(runId) as { bucket: string; summary: string | null } | null;
    if (!run) return null;
    if (status === "failed") {
      return `${run.bucket} failed: ${clip(run.summary ?? "")}`;
    }
    if (status === "interrupted") return `${run.bucket} was interrupted when the orchestrator stopped. Retry it to run it again.`;
    if (status === "awaiting_answer") {
      const asked = askedBy(db, runId);
      return asked && `${run.bucket} has a question: ${clip(asked.text)}`;
    }
    if (status === "awaiting_approval") {
      const asked = db.query("SELECT pattern FROM approval WHERE run_id = ? AND decision IS NULL ORDER BY id DESC LIMIT 1").get(runId) as {
        pattern: string;
      } | null;
      return asked && `${run.bucket} wants to use ${asked.pattern}.`;
    }
    return null;
  }

  /**
   * Notifies once when a Tracker's connection is lost, or found lost by the first call since the server started, however
   * many failures follow; clears it once it's back.
   */
  function onConnection({ tracker, condition, error }: TrackerConnection) {
    if (condition === "connected") {
      if (lost.delete(tracker)) events.publish({ type: "notification.cleared", data: { tag: trackerTagOf(tracker) } });
    } else if (condition && !lost.has(tracker)) {
      lost.add(tracker);
      deliver({
        title: titleFor(instanceName, TRACKER_NAMES[tracker]),
        options: { tag: trackerTagOf(tracker), body: `${CONDITION_LABELS[condition]}: ${error}`, requireInteraction: true, data: { url: "/" } },
      });
    }
  }

  /** Notifies once when the Claude Connection is lost, however many checks or Runs fail after; clears it once it's back. */
  function onClaudeConnection({ condition, error }: ClaudeConnection) {
    if (condition === "connected") {
      if (claudeLost) events.publish({ type: "notification.cleared", data: { tag: CLAUDE_TAG } });
      claudeLost = false;
    } else if (condition && !claudeLost) {
      claudeLost = true;
      deliver({
        title: titleFor(instanceName, "Claude Code"),
        options: { tag: CLAUDE_TAG, body: `${CONDITION_LABELS[condition]}: ${error}`, requireInteraction: true, data: { url: "/" } },
      });
    }
  }

  /** An open app closes the owner's notification, if it has one on screen. */
  function clear(owner: RunOwner) {
    const [where, id] = ownerWhere(owner);
    if (db.query(`DELETE FROM sticky_notification WHERE ${where} RETURNING 1`).get(id)) {
      events.publish({ type: "notification.cleared", data: { tag: tagOf(owner) } });
    }
  }

  return {
    /** Saves the browser's subscription; subscribing again with the same endpoint replaces it. */
    subscribe({ endpoint, keys }: PushSubscription) {
      db.query(
        `INSERT INTO push_subscription (endpoint, p256dh, auth) VALUES (?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
      ).run(endpoint, keys.p256dh, keys.auth);
    },

    /** The user dealt with the Run owner: an open app closes its notification, if it has one on screen. */
    clear,

    /** The user asked to Stop the Run, so it needs nothing more from them, even if Claude finished before stopping. */
    stopping(runId: number) {
      stopped.add(runId);
    },

    /**
     * Notifies when a Run fails, awaits approval or an answer, or was interrupted, unless the user stopped it, or a Tracker
     * Connection or the Claude Connection is lost. A Run that finishes needs nothing, so its notification, if it was still waiting on the user, closes.
     */
    onEvent(event: AppEvent) {
      if (event.type === "tracker-connection.changed") return onConnection(event.data);
      if (event.type === "claude-connection.changed") return onClaudeConnection(event.data);
      if (event.type !== "run.changed") return;
      const { runId, status } = event.data;
      if (stopped.has(runId)) {
        if (!STARTED_STATUSES.includes(status)) stopped.delete(runId); // it has ended
        return;
      }
      const body = noticeFor(runId, status);
      if (body) notify(event.data, body);
      // What it waited on was abandoned, so a notification for it would linger.
      else if (status === "finished") clear(event.data);
    },

    /** Tells the user why the Work Item, whose Run finished, didn't advance. */
    stayed: (workItemId: number, body: string) => notify({ workItemId }, body),
  };
}
