import type { Database, SQLQueryBindings } from "bun:sqlite";
import { readArrivalIds, recordSightings } from "./arrivals.ts";
import { readLinedUp, type LinedUp } from "./lined-up.ts";
import { localDay, NO_TRACKER, readSettings, type CreationCutoff, type Settings } from "./settings.ts";
import { GITHUB_CLOSED, GITHUB_OPEN, TrackerError, type ListedWorkItem, type Tracker, type TrackerGateways, type TrackerScope, type WorkItem } from "./tracker.ts";

/** A Tracker a refresh couldn't list, and why. */
export type RefreshFailure = { tracker: Tracker; error: string };
export type RefreshResult = { ok: true; count: number; failures: RefreshFailure[] } | { ok: false; error: string };

/**
 * What each enabled Tracker lists, by Settings: ADO's projects once an organization is set, and each GitHub repository
 * listed.
 */
export function trackerScopes({ organization, projects, repositories }: Settings): TrackerScope[] {
  return [
    ...(organization ? [{ tracker: "ado" as const, scope: organization, projects }] : []),
    ...repositories.map(repo => ({ tracker: "github" as const, scope: repo, projects: [repo] })),
  ];
}

/**
 * Reloads the cached Work Items from their Trackers, which stay the source of truth: the Backlog becomes what they
 * return (Work Items they no longer return leave, and stop being Lined Up), and Work Items in a Pipeline are updated, or
 * kept and marked out of scope when their Tracker no longer returns them. Each Tracker is listed on its own: nothing
 * changes for one that can't be reached, and the result names it among the failures. When no Tracker can be reached, it
 * throws the first one's TrackerError.
 */
export async function refreshBacklog(db: Database, trackers: TrackerGateways): Promise<RefreshResult> {
  const settings = readSettings(db);
  const scopes = trackerScopes(settings);
  if (!scopes.length) return { ok: false, error: NO_TRACKER };
  if (!scopes.some(s => s.projects.length)) return { ok: false, error: "Add at least one Azure DevOps project in Settings first." };

  const enabled = [...new Set(scopes.map(s => s.tracker))];
  const outcomes = await Promise.allSettled(
    enabled.map(async tracker => {
      // All of a Tracker's scopes or none: one it can't list leaves that Tracker's Work Items as they were.
      const listings = await Promise.all(
        scopes.filter(s => s.tracker === tracker).map(async scope => ({ scope, items: await trackers[tracker].listMyActiveWorkItems(scope, settings.unblockingStates) })),
      );
      cacheListings(db, tracker, listings);
      return listings.reduce((count, l) => count + l.items.length, 0);
    }),
  );

  let count = 0;
  const failures: RefreshFailure[] = [];
  outcomes.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") count += outcome.value;
    else if (outcome.reason instanceof TrackerError) failures.push({ tracker: enabled[i]!, error: outcome.reason.message });
    else throw outcome.reason;
  });
  if (failures.length === enabled.length) throw (outcomes[0] as PromiseRejectedResult).reason;
  return { ok: true, count, failures };
}

/**
 * Caches everything one Tracker listed, scope by scope. An ADO Work Item new to the board takes its number as its id
 * when no other Work Item has that id, so ADO Work Items keep the ids they always had; any other gets the next free id.
 */
function cacheListings(db: Database, tracker: Tracker, listings: { scope: TrackerScope; items: ListedWorkItem[] }[]) {
  const upsert = db.query(
    `INSERT INTO work_item (id, tracker, scope, number, title, type, state, tags, project, sprint, url, predecessors, created_at)
     VALUES ((SELECT CASE WHEN ?1 = 'ado' AND NOT EXISTS (SELECT 1 FROM work_item WHERE id = ?3) THEN ?3 END), ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
     ON CONFLICT (tracker, scope, number) DO UPDATE SET title = excluded.title, type = excluded.type, state = excluded.state,
       tags = excluded.tags, project = excluded.project, sprint = excluded.sprint, url = excluded.url,
       predecessors = excluded.predecessors, created_at = excluded.created_at, out_of_scope = 0`,
  );
  const listed = listings.flatMap(({ scope, items }) => items.map(i => [scope.scope, i.number]));
  db.transaction(() => {
    // Including any from a scope the Tracker no longer lists. scope's NOCASE collation applies, as it's on the left.
    dropFromBacklog(
      db,
      `tracker = ? AND NOT EXISTS (SELECT 1 FROM json_each(?) l WHERE scope = json_extract(l.value, '$[0]') AND number = json_extract(l.value, '$[1]'))`,
      [tracker, JSON.stringify(listed)],
    );
    markOutOfScope(db, "tracker = ?", [tracker]); // until it's listed below
    for (const { scope, items } of listings) {
      for (const i of items) {
        upsert.run(tracker, scope.scope, i.number, i.title, i.type, i.state, JSON.stringify(i.tags), i.project, i.sprint, i.url, JSON.stringify(i.predecessors), i.createdAt);
      }
    }
    // A Work Item that moved to another project can't enter the Pipeline it was Lined Up for.
    db.query(
      `DELETE FROM lined_up WHERE id IN (SELECT l.id FROM lined_up l JOIN work_item w ON w.id = l.work_item_id
         JOIN pipeline p ON p.id = l.pipeline_id JOIN repo_binding r ON r.id = p.repo_binding_id
         WHERE r.tracker <> w.tracker OR r.project <> w.project)`,
    ).run(); // r.project's NOCASE collation applies, as it's on the left
    recordSightings(db, tracker, listings);
  })();
}

/**
 * Drops Backlog Work Items that the new Settings no longer cover, so the Backlog matches them before the next refresh.
 * Work Items in a Pipeline stay; a GitHub one whose repository is no longer listed is marked out of scope straight away,
 * as no refresh lists that repository again (nor GitHub at all, once its last repository goes).
 */
export function pruneBacklog(db: Database, before: Settings, after: Settings) {
  if (before.organization !== after.organization) dropFromBacklog(db, "tracker = 'ado'");
  else dropFromBacklog(db, "tracker = 'ado' AND project NOT IN (SELECT value FROM json_each(?))", [JSON.stringify(after.projects)]);
  // scope's NOCASE collation applies, as it's on the left: GitHub names are case-insensitive.
  const repositoryRemoved = "tracker = 'github' AND scope NOT IN (SELECT value FROM json_each(?))";
  const repositories = [JSON.stringify(after.repositories)];
  db.transaction(() => {
    dropFromBacklog(db, repositoryRemoved, repositories);
    markOutOfScope(db, repositoryRemoved, repositories);
  })();
}

/** Marks the cached Work Items that match `where` out of scope; only those in a Pipeline show it. */
function markOutOfScope(db: Database, where: string, params: SQLQueryBindings[]) {
  db.query(`UPDATE work_item SET out_of_scope = 1 WHERE ${where}`).run(...params);
}

/** SQL condition on `work_item`: the Work Item isn't in any Pipeline. */
export const IN_BACKLOG = "id NOT IN (SELECT work_item_id FROM placement)";

/**
 * Removes from the cache the Backlog Work Items that also match `where`, returning how many went; they stop being Lined
 * Up. The only way a cached Work Item is ever removed.
 */
export function dropFromBacklog(db: Database, where = "TRUE", params: SQLQueryBindings[] = []): number {
  return db.query(`DELETE FROM work_item WHERE ${IN_BACKLOG} AND (${where})`).run(...params).changes;
}

/**
 * An empty or missing `types` or `state` list applies no filter by it; otherwise a Work Item matches any of the types,
 * and any of the States.
 */
export type BacklogFilter = {
  project?: string;
  types?: string[];
  tag?: string;
  sprint?: string;
  state?: string[];
  /** The name of the Pipeline Work Items are Lined Up for. */
  linedUp?: string;
  q?: string;
};

/** How the Backlog lists its Work Items: by when they were created in their Tracker, oldest or newest first. */
export type BacklogOrder = "oldest" | "newest";
const BACKLOG_ORDERS: readonly BacklogOrder[] = ["oldest", "newest"];

/** The order a query asks for; a repeated key takes its first value, and an order it doesn't know lists oldest first. */
export const parseBacklogOrder = (value: string | string[] | undefined) => BACKLOG_ORDERS.find(o => o === [value].flat()[0]);

/** A Backlog Work Item, with the Pipeline it's Lined Up for, if any, and whether it's a pending Arrival. */
export type BacklogWorkItem = WorkItem & { linedUp: LinedUp | null; arrival: boolean };

export type Backlog = {
  workItems: BacklogWorkItem[];
  /**
   * Every value the Backlog can be filtered by. A picked project narrows the types, tags, sprints, States and Lined Up
   * Pipelines to its own Work Items; nothing else narrows them. States are those of the Work Items, plus open and closed
   * while any is from GitHub.
   */
  facets: { projects: string[]; types: string[]; tags: string[]; sprints: string[]; states: string[]; linedUp: string[] };
  /**
   * The filter that applied: a picked project, tag or sprint, or a chosen type or State, the facets don't offer is dropped, e.g. after
   * switching project, a refresh or changing Settings.
   */
  filter: BacklogFilter;
  /** The Creation Cutoff that applied, with the earliest creation day it let through; null for All time. */
  creationCutoff: ResolvedCutoff | null;
};

/** A Creation Cutoff other than All time, with the earliest calendar day (`YYYY-MM-DD`) it lets through as of now. */
export type ResolvedCutoff = Exclude<CreationCutoff, { kind: "all" }> & { earliest: string };

/**
 * The Creation Cutoff with the earliest calendar day a Work Item can be created on to show in the Backlog, as of now;
 * null for All time. Last N days is the day N days before today, in this machine's time zone.
 */
export function resolveCutoff(cutoff: CreationCutoff): ResolvedCutoff | null {
  if (cutoff.kind === "all") return null;
  if (cutoff.kind === "custom") return { ...cutoff, earliest: cutoff.date };
  const today = new Date();
  return { ...cutoff, earliest: localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - cutoff.days)) };
}

/**
 * Whether a Work Item created at `createdAt` passes the Creation Cutoff: its creation day, in this machine's time zone,
 * is on or after the cutoff's earliest day. One whose creation date isn't known yet always passes.
 */
export const passesCutoff = (createdAt: string | null, cutoff: ResolvedCutoff | null) => !cutoff || !createdAt || localDay(new Date(createdAt)) >= cutoff.earliest;

/**
 * The Backlog Work Items the Creation Cutoff lets through, with the facets they offer, narrowed by the filter, in `order`.
 * Lined Up Work Items always show, however old. The cutoff applies before the facets, so they only offer values of Work
 * Items that show.
 */
export function listBacklog(db: Database, filter: BacklogFilter = {}, order: BacklogOrder = "oldest"): Backlog {
  const linedUp = readLinedUp(db);
  const arrivals = readArrivalIds(db);
  const creationCutoff = resolveCutoff(readSettings(db).creationCutoff);
  const all = (db.query(`SELECT * FROM work_item WHERE ${IN_BACKLOG} ORDER BY id`).all() as WorkItemRow[])
    .filter(row => linedUp.has(row.id) || passesCutoff(row.created_at, creationCutoff))
    .sort(byCreation(order))
    .map((row): BacklogWorkItem => ({ ...toWorkItem(row), linedUp: linedUp.get(row.id) ?? null, arrival: arrivals.has(row.id) }));
  const projects = distinct(all.map(w => w.project));
  const project = offered(filter.project, projects);
  const inProject = all.filter(w => !project || w.project === project);
  // GitHub's States are fixed, so they're offered whenever a GitHub Work Item is, though only open ones are listed.
  const fixedStates = inProject.some(w => w.tracker === "github") ? [GITHUB_OPEN, GITHUB_CLOSED] : [];
  const facets = {
    projects,
    types: distinct(inProject.map(w => w.type)),
    tags: distinct(inProject.flatMap(w => w.tags)),
    sprints: distinct(inProject.flatMap(w => (w.sprint ? [w.sprint] : []))),
    states: distinct([...inProject.map(w => w.state), ...fixedStates]),
    linedUp: distinct(inProject.flatMap(w => (w.linedUp ? [w.linedUp.pipeline] : []))),
  };
  const applied: BacklogFilter = {
    ...filter,
    project,
    types: allOffered(filter.types, facets.types),
    tag: offered(filter.tag, facets.tags),
    sprint: offered(filter.sprint, facets.sprints),
    state: allOffered(filter.state, facets.states),
    linedUp: offered(filter.linedUp, facets.linedUp),
  };
  const q = filter.q?.trim().replace(/^#/, "").toLowerCase();
  return {
    workItems: inProject.filter(
      w =>
        (!applied.types || applied.types.includes(w.type)) &&
        (!applied.tag || w.tags.includes(applied.tag)) &&
        (!applied.sprint || w.sprint === applied.sprint) &&
        (!applied.state || applied.state.includes(w.state)) &&
        (!applied.linedUp || w.linedUp?.pipeline === applied.linedUp) &&
        (!q || w.title.toLowerCase().includes(q) || String(w.number).includes(q)),
    ),
    facets,
    filter: applied,
    creationCutoff,
  };
}

/**
 * Orders by creation, earliest first for `direction` 1 and latest first for -1. Work Items whose creation date isn't
 * known yet come last either way; those created at the same moment, or not known yet, follow their ids the same way.
 */
export const byCreation = (order: BacklogOrder) => (a: WorkItemRow, b: WorkItemRow) =>
  Number(a.created_at === null) - Number(b.created_at === null) ||
  (order === "newest" ? -1 : 1) * ((a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id - b.id);

const offered = (value: string | undefined, options: string[]) => (value && options.includes(value) ? value : undefined);
/** The values the options offer, or undefined when none are. */
const allOffered = (values: string[] | undefined, options: string[]) => {
  const kept = values?.filter(v => options.includes(v));
  return kept?.length ? kept : undefined;
};

export type WorkItemRow = Omit<WorkItem, "tags" | "predecessors"> & {
  scope: string;
  tags: string;
  predecessors: string;
  out_of_scope?: 0 | 1;
  created_at: string | null;
};

export const toWorkItem = ({ out_of_scope, scope, created_at, ...row }: WorkItemRow): WorkItem => ({
  ...row,
  tags: JSON.parse(row.tags),
  predecessors: JSON.parse(row.predecessors),
});

const distinct = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
