// Which Pipelines the board shows: every one, or only those Work in Progress.
import type { BoardWorkItem, Pipeline } from "./api.ts";
import type { FilterStorage } from "./backlog-filter.ts";

const STORAGE_KEY = "work-in-progress-only:v1";

/**
 * The Pipelines to show, in order, and how many are hidden. With `workInProgressOnly` off, every Pipeline is shown; with it
 * on, so are the `kept` ones, which the user created, copied or jumped to this visit to the board.
 * Navigation, Line Up choices, move checks and the Inbox use every Pipeline, not these.
 */
export function showPipelines(
  pipelines: Pipeline[],
  workInProgressOnly: boolean,
  kept: ReadonlySet<number> = new Set(),
): { shown: Pipeline[]; hidden: number } {
  const shown = workInProgressOnly ? pipelines.filter(p => kept.has(p.id) || isWorkInProgress(p)) : pipelines;
  return { shown, hidden: pipelines.length - shown.length };
}

/**
 * Whether any of the Pipeline's Buckets holds a Work Item that counts. Lined Up Work Items are still in the Backlog, not in
 * a Bucket, so they never count.
 */
function isWorkInProgress(pipeline: Pipeline): boolean {
  return pipeline.buckets.some(bucket => bucket.workItems.some(w => !isDismissedAtTheEnd(w)));
}

/** Its latest Run finished in its Pipeline's last Bucket and was Dismissed, so it's out of the Inbox (as `checkDismiss` tells). */
const isDismissedAtTheEnd = (item: BoardWorkItem) => !!item.run?.dismissed && item.inbox === null;

/** Whether the board shows only Work in Progress Pipelines on this machine; off when it can't be read. */
export function restore(storage: FilterStorage): boolean {
  try {
    return JSON.parse(storage.getItem(STORAGE_KEY) ?? "false") === true;
  } catch {
    return false;
  }
}

/** Remembers the toggle on this machine. Storage errors are ignored. */
export function remember(storage: FilterStorage, workInProgressOnly: boolean): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(workInProgressOnly));
  } catch {
    // Storage blocked or full: the toggle just isn't remembered.
  }
}

const COLLAPSED_KEY = "collapsed-pipelines:v1";

/**
 * The ids of the Pipelines this viewer collapsed on the board (ADR 0012), a view preference kept in browser storage. When
 * it can't be read, none is collapsed, so every Pipeline is shown.
 */
export function restoreCollapsed(storage: FilterStorage): Set<number> {
  try {
    const saved: unknown = JSON.parse(storage.getItem(COLLAPSED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter(id => Number.isInteger(id)) : []);
  } catch {
    return new Set();
  }
}

/** Remembers which Pipelines are collapsed in this browser. Storage errors are ignored. */
export function rememberCollapsed(storage: FilterStorage, collapsed: ReadonlySet<number>): void {
  try {
    storage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    // Storage blocked or full: the Pipelines just open expanded next time.
  }
}
