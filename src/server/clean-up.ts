// Clean Up (ADR-0002): deletes everything made on this machine for a Work Item, from any Bucket of its Pipeline.
import type { Database } from "bun:sqlite";
import { dropFromBacklog } from "./backlog.ts";
import { checkCleanUp, placementOf } from "./board.ts";
import { beingCleanedUp, readBoard, workItemExists, workItemNotFound } from "./pipelines.ts";
import type { Checkout, Commit } from "./git.ts";
import { refuse, type ChangeResult } from "./result.ts";
import { deleteFolder, folderLosses, offBranchCheckout, savedFolder, withClone, type FolderLosses } from "./work-item-folder.ts";

/**
 * The losses confirmed in a Clean Up request body, as the losses preview gave them; none when there's no body, so Clean
 * Up then deletes only what exists elsewhere.
 */
export function parseConfirmedLosses(input: unknown): FolderLosses | { error: string } {
  const { uncommittedFiles = [], unpushedCommits = [] } = (input ?? {}) as Record<string, unknown>;
  const isCommit = (c: unknown) => typeof (c as Commit | null)?.sha === "string" && typeof (c as Commit).subject === "string";
  if (!Array.isArray(uncommittedFiles) || !uncommittedFiles.every(f => typeof f === "string") || !Array.isArray(unpushedCommits) || !unpushedCommits.every(isCommit)) {
    return { error: "Say which uncommitted files and unpushed commits to delete." };
  }
  return { uncommittedFiles, unpushedCommits };
}

/** Why Clean Up would delete work beyond what the user `confirmed` losing, or null when it wouldn't. */
function checkConfirmed(losses: FolderLosses, confirmed: FolderLosses, workItemId: number): string | null {
  const unseen =
    losses.uncommittedFiles.some(f => !confirmed.uncommittedFiles.includes(f)) ||
    losses.unpushedCommits.some(c => !confirmed.unpushedCommits.some(seen => seen.sha === c.sha));
  return unseen ? `#${workItemId} has more work to lose than you confirmed. Look at what Clean Up would delete again.` : null;
}

/**
 * Deletes the Work Item's Work Item Folder, local branch and Runs, uncommitted changes and unpushed commits included, and
 * takes it out of its Pipeline, leaving a plain Backlog Work Item that starts a new Claude session if placed again; an
 * out-of-scope one leaves the cache too, since its Tracker no longer returns it. Refused, changing nothing, while a Run is
 * active, or when it would delete work the user didn't `confirmed` losing. The Work Item stays in its Bucket, locked, until
 * the folder and branch are gone; it throws GitError when git fails, leaving the Work Item there unlocked.
 */
export async function cleanUp(db: Database, workItemId: number, confirmed: FolderLosses): Promise<ChangeResult> {
  if (!workItemExists(db, workItemId)) return refuse(404, workItemNotFound(workItemId));
  const board = readBoard(db);
  const blocked = checkCleanUp(board, workItemId);
  if (blocked) return refuse(409, blocked);
  const { pipeline } = placementOf(board, workItemId)!;
  const clone = cloneOf(db, pipeline.repoBindingId);

  return withClone(clone, async (): Promise<ChangeResult> => {
    const folder = savedFolder(db, workItemId);
    const refused = folder && checkConfirmed(await folderLosses(clone, folder, pipeline.baseBranch), confirmed, workItemId);
    if (refused) return refuse(409, refused);
    // The git checks take a while, so a Run may have started meanwhile: check again as the Work Item is locked.
    const cleaning = beingCleanedUp(db);
    const late = checkCleanUp(readBoard(db), workItemId);
    if (late) return refuse(409, late);
    cleaning.add(workItemId);
    try {
      if (folder) await deleteFolder(clone, folder);
      db.transaction(() => {
        db.query("DELETE FROM run WHERE work_item_id = ?").run(workItemId); // their events go with them
        db.query("DELETE FROM work_item_folder WHERE work_item_id = ?").run(workItemId);
        db.query("DELETE FROM placement WHERE work_item_id = ?").run(workItemId);
        // Out of scope, it's no Backlog Work Item either. (A refresh may have brought it back in scope meanwhile.)
        dropFromBacklog(db, "id = ? AND out_of_scope = 1", [workItemId]);
      })();
    } finally {
      cleaning.delete(workItemId);
    }
    return { ok: true };
  });
}

/**
 * What Clean Up would delete that exists nowhere else, so the user can confirm losing it; `branch` is null before a Run,
 * and `checkout` is what the worktree has checked out when it's off that branch. Refused whenever Clean Up would be.
 */
export async function cleanUpLosses(
  db: Database,
  workItemId: number,
): Promise<ChangeResult<FolderLosses & { branch: string | null; checkout: Checkout | null }>> {
  if (!workItemExists(db, workItemId)) return refuse(404, workItemNotFound(workItemId));
  const board = readBoard(db);
  const blocked = checkCleanUp(board, workItemId);
  if (blocked) return refuse(409, blocked);
  const folder = savedFolder(db, workItemId);
  if (!folder) return { ok: true, branch: null, checkout: null, uncommittedFiles: [], unpushedCommits: [] };
  const { pipeline } = placementOf(board, workItemId)!;
  const clone = cloneOf(db, pipeline.repoBindingId);
  const [losses, checkout] = await Promise.all([folderLosses(clone, folder, pipeline.baseBranch), offBranchCheckout(folder)]);
  return { ok: true, branch: folder.branch, checkout, ...losses };
}

const cloneOf = (db: Database, repoBindingId: number) =>
  (db.query("SELECT local_path AS clone FROM repo_binding WHERE id = ?").get(repoBindingId) as { clone: string }).clone;
