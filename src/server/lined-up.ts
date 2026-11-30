// Lining Up Backlog Work Items for a Pipeline, and intake: Lined Up Work Items entering their Pipeline's first Bucket on
// their own once they can.
import type { Database } from "bun:sqlite";
import { endStaleArrivals } from "./arrivals.ts";
import { toWorkItem, type WorkItemRow } from "./backlog.ts";
import { checkIntake, checkProject } from "./board.ts";
import { PIPELINE_NOT_FOUND, readBoard, workItemNotFound } from "./pipelines.ts";
import { refuse, type ChangeResult } from "./result.ts";
import { cachedWorkItem, parseWorkItemIds } from "./work-items.ts";
import { readSettings } from "./settings.ts";

/** The Pipeline a Backlog Work Item is Lined Up for, and why it hasn't entered yet (null when nothing holds it back). */
export type LinedUp = { pipelineId: number; pipeline: string; waiting: string | null };

/** The Work Items to Line Up for `pipelineId`, or to stop Lining Up when it's null. */
export type LineUpInput = { workItemIds: number[]; pipelineId: number | null };

export function parseLineUp(input: unknown): LineUpInput | { error: string } {
  const ids = parseWorkItemIds(input, "Choose at least one Work Item.");
  if ("error" in ids) return ids;
  const { pipelineId } = (input ?? {}) as Record<string, unknown>;
  if (pipelineId !== null && !Number.isInteger(pipelineId)) return { error: "Choose a Pipeline, or none." };
  return { ...ids, pipelineId: pipelineId as number | null };
}

/**
 * Lines Up the Backlog Work Items for a Pipeline in their project, or stops Lining them Up. All of them change, or none
 * when any is refused. One already Lined Up keeps its place in line when its Pipeline changes.
 */
export function lineUp(db: Database, { workItemIds, pipelineId }: LineUpInput): ChangeResult {
  return db.transaction((): ChangeResult => {
    const pipeline = pipelineId === null ? null : readBoard(db).find(p => p.id === pipelineId);
    if (pipeline === undefined) return refuse(404, PIPELINE_NOT_FOUND);
    for (const id of workItemIds) {
      const item = cachedWorkItem(db, id);
      if (!item) return refuse(404, workItemNotFound(id));
      if (!item.inBacklog) return refuse(409, `#${item.number} is already in a Pipeline, so it can't be Lined Up.`);
      const elsewhere = pipeline && checkProject(pipeline, { id, number: item.number, tracker: item.tracker, project: item.project });
      if (elsewhere) return refuse(409, elsewhere);
    }
    const ids = JSON.stringify(workItemIds);
    if (pipeline) {
      db.query(
        `INSERT INTO lined_up (work_item_id, pipeline_id) SELECT value, ?2 FROM json_each(?1) WHERE TRUE
         ON CONFLICT (work_item_id) DO UPDATE SET pipeline_id = ?2`,
      ).run(ids, pipeline.id);
      endStaleArrivals(db);
      db.query(
        `INSERT INTO last_line_up (tracker, project, pipeline_id) VALUES (?1, ?2, ?3)
         ON CONFLICT (tracker, project) DO UPDATE SET pipeline_id = ?3`,
      ).run(pipeline.tracker, pipeline.project, pipeline.id);
    } else {
      db.query("DELETE FROM lined_up WHERE work_item_id IN (SELECT value FROM json_each(?))").run(ids);
    }
    return { ok: true };
  })();
}

/** Each Lined Up Work Item, by ID, with its Pipeline and why it's waiting. */
export const readLinedUp = (db: Database): Map<number, LinedUp> => new Map(linedUpItems(db).map(i => [i.id, i.linedUp]));

/** Each Lined Up Work Item, oldest Lined Up first, with its Pipeline, why it's waiting and the first Bucket it would enter. */
function linedUpItems(db: Database): { id: number; linedUp: LinedUp; firstBucketId?: number }[] {
  const rows = db
    .query("SELECT w.*, l.pipeline_id AS pipelineId FROM lined_up l JOIN work_item w ON w.id = l.work_item_id ORDER BY l.id")
    .all() as (WorkItemRow & { pipelineId: number })[];
  if (!rows.length) return [];
  const pipelines = readBoard(db);
  const { readyTag } = readSettings(db);
  return rows.map(({ pipelineId, ...row }) => {
    const pipeline = pipelines.find(p => p.id === pipelineId)!;
    const waiting = checkIntake(pipelines, pipeline, toWorkItem(row), readyTag);
    return { id: row.id, linedUp: { pipelineId, pipeline: pipeline.name, waiting }, firstBucketId: pipeline.buckets[0]?.id };
  });
}

/** Moves a Work Item into a Bucket by the Board's rules, as a drag does, relay and all. */
type Enter = (workItemId: number, bucketId: number) => Promise<ChangeResult<object>>;

/**
 * Intake: moves every Lined Up Work Item that can enter its Pipeline into the first Bucket, oldest Lined Up first,
 * resolving to how many entered. Entering takes it out of the Backlog, so it's no longer Lined Up; one whose move is
 * refused, or fails, stays Lined Up for the next intake. Intakes run one at a time, and never fail the change that
 * triggered them.
 */
export function createIntake({ db, enter }: { db: Database; enter: Enter }) {
  let last: Promise<unknown> = Promise.resolve();

  async function intake(): Promise<number> {
    let entered = 0;
    const tried = new Set<number>();
    // Read again before each move: while a move waits on its Tracker, the user may change what's Lined Up.
    for (;;) {
      // Nothing holds it back, so its Pipeline has a first Bucket.
      const next = linedUpItems(db).find(i => !tried.has(i.id) && !i.linedUp.waiting);
      if (!next) return entered;
      tried.add(next.id);
      try {
        if ((await enter(next.id, next.firstBucketId!)).ok) entered++;
      } catch (e) {
        console.error(`Intake couldn't move #${next.id}:`, e);
      }
    }
  }

  return function runIntake(): Promise<number> {
    const next = last.catch(() => {}).then(intake);
    last = next;
    return next;
  };
}
