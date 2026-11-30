// What the drawer reads live from its Tracker about a Work Item on the board, and the one State write allowed outside a
// Status Bucket: for Work Items in the Backlog (ADR 0001, amended).
import type { Database } from "bun:sqlite";
import { dropFromBacklog, IN_BACKLOG } from "./backlog.ts";
import { workItemNotFound } from "./pipelines.ts";
import { refuse, type ChangeResult } from "./result.ts";
import type { AllowedState, Child, TrackerGateways, WorkItemRef } from "./tracker.ts";

export type Children = { children: Omit<Child, "order">[]; summary: { total: number; closed: number } };

type CachedWorkItem = WorkItemRef & { type: string; inBacklog: boolean };

/** The distinct Work Item IDs a request names, or `emptyError` when it doesn't name any. */
export function parseWorkItemIds(input: unknown, emptyError: string): { workItemIds: number[] } | { error: string } {
  const { workItemIds } = (input ?? {}) as Record<string, unknown>;
  if (!Array.isArray(workItemIds) || !workItemIds.length || !workItemIds.every(Number.isInteger)) return { error: emptyError };
  return { workItemIds: [...new Set(workItemIds as number[])] };
}

/** The cached Work Item's identity in its Tracker, its type, and whether it's in the Backlog; null when the board doesn't know it. */
export function cachedWorkItem(db: Database, id: number): CachedWorkItem | null {
  const row = db
    .query(`SELECT tracker, scope, project, number, type, ${IN_BACKLOG} AS inBacklog FROM work_item WHERE id = ?`)
    .get(id) as (Omit<CachedWorkItem, "inBacklog"> & { inBacklog: number }) | null;
  return row && { ...row, inBacklog: !!row.inBacklog };
}

/** The Work Item's direct Children, fetched live, in the Tracker's backlog order and then by number. */
export async function listChildren(db: Database, trackers: TrackerGateways, id: number): Promise<ChangeResult<Children>> {
  const item = cachedWorkItem(db, id);
  if (!item) return refuse(404, workItemNotFound(id));
  const all = await trackers[item.tracker].listChildren(item);
  all.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.id - b.id);
  return {
    ok: true,
    children: all.map(({ order, ...c }) => c),
    summary: { total: all.length, closed: all.filter(c => c.closed).length },
  };
}

/** The States the Work Item's type allows in its project. */
export async function listStates(db: Database, trackers: TrackerGateways, id: number): Promise<ChangeResult<{ states: AllowedState[] }>> {
  const item = cachedWorkItem(db, id);
  if (!item) return refuse(404, workItemNotFound(id));
  return { ok: true, states: await trackers[item.tracker].listStates(item, item.type) };
}

const IN_PIPELINE = "This Work Item is in a Pipeline, so its State changes only through Status Buckets.";

/**
 * Sets a Backlog Work Item's State in its Tracker, then in the cache. A closed State takes it out of the Backlog. When the
 * Tracker refuses, it throws TrackerError and the cache is left as it was.
 */
export async function setState(
  db: Database,
  trackers: TrackerGateways,
  id: number,
  state: string,
): Promise<ChangeResult<{ state: string; leftBacklog: boolean }>> {
  const item = cachedWorkItem(db, id);
  if (!item) return refuse(404, workItemNotFound(id));
  if (!item.inBacklog) return refuse(409, IN_PIPELINE);
  const tracker = trackers[item.tracker];
  const allowed = (await tracker.listStates(item, item.type)).find(s => s.name === state);
  if (!allowed) return refuse(400, `A ${item.type} in ${item.project} can't be in the State "${state}".`);

  await tracker.setState(item, state);

  // It may have been placed in a Pipeline while the Tracker answered; it then keeps its place and just follows its State.
  db.query("UPDATE work_item SET state = ? WHERE id = ?").run(state, id);
  const leftBacklog = allowed.closed && dropFromBacklog(db, "id = ?", [id]) > 0;
  return { ok: true, state, leftBacklog };
}
