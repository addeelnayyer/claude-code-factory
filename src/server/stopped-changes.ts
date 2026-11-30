// Uncommitted changes that a stopped Run left in its Work Item's worktree. They lock the Work Item until the user
// discards them or commits them as WIP.
import type { Database } from "bun:sqlite";
import { commitAll, discardChanges, GitError, uncommittedChanges, uncommittedDiff, type ChangedFile } from "./git.ts";
import { refuseMissingWorkItem } from "./pipelines.ts";
import { refuse, type ChangeResult } from "./result.ts";
import { savedWorkItemFolder } from "./work-item-folder.ts";

export type WorktreeChanges = { files: ChangedFile[]; diff: string };

/** The uncommitted changes in the Work Item's worktree; none before its first Run makes one. */
export async function readChanges(db: Database, workItemId: number): Promise<ChangeResult<WorktreeChanges>> {
  const missing = refuseMissingWorkItem(db, workItemId);
  if (missing) return missing;
  const folder = savedWorkItemFolder(db, workItemId);
  if (!folder) return { ok: true, files: [], diff: "" };
  return gitResult(async () => {
    const files = await uncommittedChanges(folder.worktree);
    return { files, diff: await uncommittedDiff(folder.worktree, files) };
  });
}

/** Resets and cleans the worktree, unlocking the Work Item. */
export const discard = (db: Database, workItemId: number) => unlock(db, workItemId, discardChanges);

/** Commits everything in the worktree on the Work Item's branch, unlocking the Work Item. */
export const commitWip = (db: Database, workItemId: number) =>
  unlock(db, workItemId, async (worktree, run) => {
    // The user may have tidied up by hand already, leaving nothing to commit.
    if ((await uncommittedChanges(worktree)).length) await commitAll(worktree, `WIP: #${workItemId} ${run.title} (stopped in ${run.bucketName})`);
  });

type LockingRun = { id: number; title: string; bucketName: string };

/** Runs `resolve` on the worktree of the stopped Run that locks the Work Item, then unlocks it. */
async function unlock(db: Database, workItemId: number, resolve: (worktree: string, run: LockingRun) => Promise<void>): Promise<ChangeResult> {
  const missing = refuseMissingWorkItem(db, workItemId);
  if (missing) return missing;
  const run = db
    .query(
      `SELECT r.id, w.title, r.bucket_name AS bucketName FROM run r JOIN work_item w ON w.id = r.work_item_id
       WHERE r.work_item_id = ? AND r.dirty = 1 ORDER BY r.id DESC LIMIT 1`,
    )
    .get(workItemId) as LockingRun | null;
  const folder = savedWorkItemFolder(db, workItemId);
  if (!run || !folder) return refuse(409, `#${workItemId} has no uncommitted changes from a stopped Run.`);
  const done = await gitResult(() => resolve(folder.worktree, run).then(() => ({})));
  if (done.ok) db.query("UPDATE run SET dirty = 0 WHERE id = ?").run(run.id);
  return done;
}

/** `work`'s result, or a 409 with git's reason when it failed. */
async function gitResult<T extends object>(work: () => Promise<T>): Promise<ChangeResult<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (e) {
    if (e instanceof GitError) return refuse(409, e.message);
    throw e;
  }
}
