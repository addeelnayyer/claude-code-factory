// Arrivals: Work Items seen for the first time at a check of their Tracker, pending until the user decides about them.
import type { Database } from "bun:sqlite";
import { byCreation, passesCutoff, resolveCutoff, toWorkItem, trackerScopes, type BacklogOrder, type WorkItemRow } from "./backlog.ts";
import { checkProject, whyItWouldWait } from "./board.ts";
import { readBoard } from "./pipelines.ts";
import { readSettings, type Settings } from "./settings.ts";
import type { ListedWorkItem, Tracker, TrackerScope, WorkItem } from "./tracker.ts";
import { parseWorkItemIds } from "./work-items.ts";

/** A pending Arrival, with why it would wait if it were Lined Up (null when nothing would hold it back). */
export type Arrival = WorkItem & { waiting: string | null };

/**
 * One project's pending Arrivals, in Backlog Order, with the Pipelines they can be Lined Up for and the one the picker
 * starts on: the last used for the project, or else its first (null when it has none).
 */
export type ArrivalGroup = { key: string; tracker: Tracker; project: string; pipelines: { id: number; name: string }[]; startingPipelineId: number | null; arrivals: Arrival[] };

/**
 * Records what a successful check of `tracker` listed as seen, and makes Arrivals of what hadn't been, leaving
 * `endStaleArrivals` to end those that don't apply. A project or repository's first check only records, even when it
 * lists nothing, so a Tracker just turned on or a project or repository just added in Settings brings no Arrivals. Runs
 * once the listed Work Items are cached.
 */
export function recordSightings(db: Database, tracker: Tracker, listings: { scope: TrackerScope; items: ListedWorkItem[] }[]) {
  const firstCheck = db.query("DELETE FROM project_awaiting_first_check WHERE tracker = ? AND scope = ? AND project = ?");
  const see = db.query("INSERT OR IGNORE INTO seen_work_item (tracker, scope, number) VALUES (?, ?, ?)");
  const arrive = db.query("INSERT INTO arrival (work_item_id) SELECT id FROM work_item WHERE tracker = ? AND scope = ? AND number = ?");
  for (const { scope, items } of listings) {
    const firstChecked = new Set<string>();
    for (const project of scope.projects) {
      if (firstCheck.run(tracker, scope.scope, project).changes) firstChecked.add(project.toLowerCase());
    }
    for (const item of items) {
      if (see.run(tracker, scope.scope, item.number).changes && !firstChecked.has(item.project.toLowerCase())) arrive.run(tracker, scope.scope, item.number);
    }
  }
  endStaleArrivals(db);
}

/** Puts the projects and repositories `after` adds to `before` in line for a first check, so they bring no Arrivals. */
export function awaitFirstChecks(db: Database, before: Settings, after: Settings) {
  const projects = (settings: Settings) => trackerScopes(settings).flatMap(s => s.projects.map(project => [s.tracker, s.scope, project] as const));
  const key = (project: readonly string[]) => project.join(" ").toLowerCase();
  const had = new Set(projects(before).map(key));
  const awaiting = db.query("INSERT OR IGNORE INTO project_awaiting_first_check (tracker, scope, project) VALUES (?, ?, ?)");
  for (const project of projects(after)) {
    if (!had.has(key(project))) awaiting.run(...project);
  }
}

export const parsePass = (input: unknown) => parseWorkItemIds(input, "Choose at least one Arrival.");

/** Ends the Arrivals. Their sightings stay, so they aren't offered again; one that has already ended is left alone. */
export function endArrivals(db: Database, workItemIds: number[]) {
  db.query("DELETE FROM arrival WHERE work_item_id IN (SELECT value FROM json_each(?))").run(JSON.stringify(workItemIds));
}

/**
 * Ends the pending Arrivals that no longer apply: those Lined Up, in a Pipeline, in a project with no Pipeline, or older
 * than the Creation Cutoff. One whose Work Item leaves the cache goes with it. Their sightings stay, so they're never
 * offered again. Runs after every change that can make one stop applying.
 */
export function endStaleArrivals(db: Database) {
  const cutoff = resolveCutoff(readSettings(db).creationCutoff);
  // r.project's NOCASE collation applies, as it's on the left.
  const pending = db
    .query(
      `SELECT w.id, w.created_at, w.id IN (SELECT work_item_id FROM placement UNION SELECT work_item_id FROM lined_up)
         OR NOT EXISTS (SELECT 1 FROM pipeline p JOIN repo_binding r ON r.id = p.repo_binding_id WHERE r.tracker = w.tracker AND r.project = w.project) AS stale
       FROM arrival a JOIN work_item w ON w.id = a.work_item_id`,
    )
    .all() as (Pick<WorkItemRow, "id" | "created_at"> & { stale: 0 | 1 })[];
  endArrivals(db, pending.filter(w => w.stale || !passesCutoff(w.created_at, cutoff)).map(w => w.id));
}

/** The ids of the Work Items that are pending Arrivals. */
export const readArrivalIds = (db: Database) => new Set((db.query("SELECT work_item_id AS id FROM arrival").all() as { id: number }[]).map(a => a.id));

/** The pending Arrivals, whatever the Backlog Filter: one group for each project of each Tracker, sorted by project. */
export function listArrivals(db: Database, order: BacklogOrder = "oldest"): ArrivalGroup[] {
  const rows = (db.query("SELECT w.* FROM arrival a JOIN work_item w ON w.id = a.work_item_id").all() as WorkItemRow[]).sort(byCreation(order));
  if (!rows.length) return [];
  const pipelines = readBoard(db);
  const { readyTag } = readSettings(db);
  const lastUsed = db.query("SELECT pipeline_id AS id FROM last_line_up WHERE tracker = ? AND project = ?");
  const groups = new Map<string, ArrivalGroup>();
  for (const row of rows) {
    const item = toWorkItem(row);
    const key = `${item.tracker} ${item.project.toLowerCase()}`;
    if (!groups.has(key)) {
      const own = pipelines.filter(p => !checkProject(p, item)).map(({ id, name }) => ({ id, name }));
      const last = lastUsed.get(item.tracker, item.project) as { id: number } | null;
      groups.set(key, { key, tracker: item.tracker, project: item.project, pipelines: own, startingPipelineId: last?.id ?? own[0]?.id ?? null, arrivals: [] });
    }
    groups.get(key)!.arrivals.push({ ...item, waiting: whyItWouldWait(item, readyTag) });
  }
  return [...groups.values()].sort((a, b) => a.project.localeCompare(b.project) || a.tracker.localeCompare(b.tracker));
}
