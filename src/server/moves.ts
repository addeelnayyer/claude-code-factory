// Moving a Work Item into a Bucket. A Prompt Bucket starts a Run; a Status Bucket sets its state in the Work Item's Tracker
// and runs nothing (ADR-0001).
// The user moves Work Items by hand, and a finished Run or an accepted state advances its own the same way (ADR-0003).
import type { Database } from "bun:sqlite";
import { placementOf } from "./board.ts";
import { checkPlacement, moveWorkItem, readBoard } from "./pipelines.ts";
import { refuse, type ChangeResult } from "./result.ts";
import type { createRuns } from "./runs.ts";
import { TRACKER_NAMES, TrackerError, type TrackerGateways } from "./tracker.ts";
import { cachedWorkItem } from "./work-items.ts";

type Deps = {
  db: Database;
  trackers: TrackerGateways;
  runs: ReturnType<typeof createRuns>;
  /** Called once its Tracker has accepted the state of a Status Bucket the Work Item entered, so it can advance. */
  onEntered: (workItemId: number) => void;
};

export function createMoves({ db, trackers, runs, onEntered }: Deps) {
  // Work Items waiting on their Tracker to accept a state, so a second move can't slip past the rules meanwhile.
  const settingState = new Set<number>();

  /**
   * Moves the Work Item into a Bucket, if the Board's rules allow it. Into a Status Bucket, its Tracker must accept the state
   * first, or the Work Item stays where it is; into a Prompt Bucket, the Bucket's Run starts.
   */
  async function move(workItemId: number, bucketId: number): Promise<ChangeResult<{ runId: number | null }>> {
    const item = cachedWorkItem(db, workItemId);
    if (item && settingState.has(workItemId)) {
      return refuse(409, `#${workItemId} is already moving. Wait for ${TRACKER_NAMES[item.tracker]} to answer.`);
    }
    const target = db.query("SELECT state FROM bucket WHERE id = ?").get(bucketId) as { state: string | null } | null;
    if (!target || target.state === null) return runs.move(workItemId, bucketId); // checks the rules itself
    const allowed = checkPlacement(db, workItemId, bucketId);
    if (!allowed.ok) return allowed;
    const { state } = target;
    const ref = item!; // checkPlacement found it

    settingState.add(workItemId);
    try {
      await trackers[ref.tracker].setState(ref, state);
    } catch (e) {
      if (e instanceof TrackerError) return refuse(409, `${TRACKER_NAMES[ref.tracker]} didn't set #${workItemId} to ${state}: ${e.message}`);
      throw e;
    } finally {
      settingState.delete(workItemId);
    }
    // The rules are checked again, in case the board changed while the Tracker answered.
    return db.transaction((): ChangeResult<{ runId: null }> => {
      const moved = moveWorkItem(db, workItemId, bucketId);
      if (!moved.ok) return moved;
      db.query("UPDATE work_item SET state = ? WHERE id = ?").run(state, workItemId);
      return { ok: true, runId: null };
    })();
  }

  /**
   * Moves the Work Item, whose Run just finished or whose state its Tracker just accepted, into the next Bucket by the same
   * rules as a move by hand, and on through each Status Bucket whose state its Tracker accepts, until it enters a Prompt Bucket (whose Run
   * starts) or the last Bucket. Answers why it stayed where it is instead, if the user needs to know: a Run finished in the
   * last Bucket, or a move was refused.
   */
  async function advance(workItemId: number): Promise<string | null> {
    for (;;) {
      const placement = placementOf(readBoard(db), workItemId);
      if (!placement) return null; // it left the board meanwhile
      const { pipeline, index } = placement;
      const from = pipeline.buckets[index]!;
      const next = pipeline.buckets[index + 1];
      // A Run that finishes in the last Bucket still needs the user; a Status Bucket there has nothing more to do.
      if (!next) return from.kind === "prompt" ? `${from.name} finished. It's the last Bucket in ${pipeline.name}.` : null;
      const done =
        from.kind === "prompt" ? `${from.name} finished, but #${workItemId}` : `#${workItemId} is ${from.state} in ${TRACKER_NAMES[pipeline.tracker]}, but it`;
      const refused = (why: string) => `${done} can't move on to ${next.name}: ${why}`;
      try {
        const moved = await move(workItemId, next.id);
        if (!moved.ok) return refused(moved.error);
        if (moved.runId !== null) return null; // its Run carries the relay on
      } catch (e) {
        // No request is waiting on an answer, so even an unexpected error is the user's to see.
        if (!(e instanceof TrackerError)) console.error(`#${workItemId} couldn't advance to ${next.name}:`, e);
        return refused((e as Error).message);
      }
    }
  }

  /**
   * Moves the Work Item into a Bucket as the user does, by a drag or by Lining it Up. Into a Status Bucket, the relay
   * carries on now that its Tracker has accepted its state; into a Prompt Bucket, once the Run finishes.
   */
  async function enter(workItemId: number, bucketId: number): Promise<ChangeResult<{ runId: number | null }>> {
    const moved = await move(workItemId, bucketId);
    if (moved.ok && moved.runId === null) onEntered(workItemId);
    return moved;
  }

  return { enter, advance };
}
