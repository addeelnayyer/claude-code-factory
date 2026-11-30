// The Work Item Folder (ADR-0002): `<worktree root>/<tracker>-<number>/` (`ado-<id>` in ADO, by its ADO id), holding the worktree in `repo/` and `artifacts/`.
import type { Database } from "bun:sqlite";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { WorkItem } from "./tracker.ts";
import {
  addWorktree,
  type Checkout,
  checkoutOf,
  type Commit,
  deleteLocalBranch,
  fetchBranchIfReachable,
  GitError,
  lostCommits,
  pruneWorktrees,
  resolveBranch,
  uncommittedChanges,
  workingTreeRoot,
} from "./git.ts";

export type WorkItemFolder = { path: string; worktree: string; artifacts: string; branch: string };

type Binding = { localPath: string; baseBranch: string; worktreeRoot: string };

/** The Work Item a folder is for: its board id, and its Tracker, number and title, which name its folder and branch. */
type Item = Pick<WorkItem, "id" | "tracker" | "number" | "title">;

/** Worktree changes to one clone, one at a time: git locks the clone's shared files while adding a worktree. */
const queues = new Map<string, Promise<unknown>>();

/**
 * The Work Item's folder, created on its first Run with a worktree on `<tracker>/<number>-<slug>` from the base branch. Later Runs
 * reuse it where it was first made, even if the Repo Binding's worktree root has changed since. Throws GitError when it
 * can't be made.
 */
export function ensureWorkItemFolder(db: Database, binding: Binding, item: Item): Promise<WorkItemFolder> {
  return withClone(binding.localPath, () => create(db, binding, item));
}

/** How many worktree changes are queued or under way, on any clone. */
let changing = 0;

/** Whether a worktree change is queued or under way on any clone, such as a Clean Up. */
export const changingWorktrees = () => changing > 0;

/** Runs `task` once earlier worktree changes to the clone at `clone` have finished, and before later ones start. */
export function withClone<T>(clone: string, task: () => Promise<T>): Promise<T> {
  changing++;
  const next = (queues.get(clone) ?? Promise.resolve()).then(task).finally(() => changing--);
  queues.set(clone, next.catch(() => {}));
  return next;
}

async function create(db: Database, binding: Binding, item: Item): Promise<WorkItemFolder> {
  const folder = savedWorkItemFolder(db, item.id) ?? folderAt(join(binding.worktreeRoot, `${item.tracker}-${item.number}`), branchName(item));
  const { path } = folder;

  if (await exists(folder.worktree)) {
    if ((await workingTreeRoot(folder.worktree)) !== (await realpath(folder.worktree))) {
      throw new GitError(`${folder.worktree} already exists but isn't a git worktree. Move it out of the way, then Retry.`);
    }
  } else {
    const base = await resolveBranch(binding.localPath, binding.baseBranch);
    if (!base) throw new GitError(`${binding.localPath} has no branch called ${binding.baseBranch}. Fetch it, then Retry.`);
    await mkdir(path, { recursive: true });
    await addWorktree(binding.localPath, folder.worktree, folder.branch, base);
  }
  await mkdir(folder.artifacts, { recursive: true });
  db.query("INSERT INTO work_item_folder (work_item_id, path, branch) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(item.id, path, folder.branch);
  return folder;
}

export type SavedFolder = { path: string; branch: string };

/** Where the Work Item's folder was made and its branch, or null when no Run has made one. */
export const savedFolder = (db: Database, workItemId: number) =>
  db.query("SELECT path, branch FROM work_item_folder WHERE work_item_id = ?").get(workItemId) as SavedFolder | null;

/**
 * The work that deleting the folder would lose, whichever branch or commit its worktree is on: the worktree's uncommitted
 * files, and as `unpushedCommits` the commits on its branch or its worktree's HEAD that no remote and no other local
 * branch holds.
 */
export type FolderLosses = { uncommittedFiles: string[]; unpushedCommits: Commit[] };

/**
 * What deleting the folder would lose; nothing of what's already gone, nor commits whose changes the remote's copy of
 * `baseBranch` has, fetched first.
 */
export async function folderLosses(clone: string, folder: SavedFolder, baseBranch: string): Promise<FolderLosses> {
  const checkout = await existingWorktree(folder);
  // Offline, the copy fetched before will do: it can only name more commits, never fewer.
  await fetchBranchIfReachable(clone, baseBranch);
  const base = await resolveBranch(clone, `origin/${baseBranch}`);
  const [changes, commits] = await Promise.all([checkout ? uncommittedChanges(checkout) : [], lostCommits(clone, folder.branch, checkout, base)]);
  return { uncommittedFiles: changes.map(c => c.path), unpushedCommits: commits };
}

/** What the folder's worktree has checked out when that isn't its branch; null when it is, or there's no worktree. */
export async function offBranchCheckout(folder: SavedFolder): Promise<Checkout | null> {
  const worktree = await existingWorktree(folder);
  if (!worktree) return null;
  const checkout = await checkoutOf(worktree);
  return !checkout.detached && checkout.name === folder.branch ? null : checkout;
}

/**
 * Deletes the folder, prunes its worktree and deletes its local branch, leaving remotes alone. Call inside withClone.
 * Throws GitError when git or the deletion fails.
 */
export async function deleteFolder(clone: string, folder: SavedFolder) {
  await removeFolder(folder.path);
  await deleteLocalBranch(clone, folder.branch);
}

/** Deletes the folder of a worktree on no branch and has the clone forget it. Call inside withClone. Throws GitError when either fails. */
export async function deleteDetachedFolder(clone: string, path: string) {
  await removeFolder(path);
  await pruneWorktrees(clone);
}

const removeFolder = (path: string) =>
  rm(path, { recursive: true, force: true }).catch(e => {
    throw new GitError(`Couldn't delete ${path}: ${(e as Error).message}`);
  });

/** Where the Work Item's folder was made by its first Run, or null before that. */
export function savedWorkItemFolder(db: Database, workItemId: number): WorkItemFolder | null {
  const saved = savedFolder(db, workItemId);
  return saved && folderAt(saved.path, saved.branch);
}

const folderAt = (path: string, branch: string): WorkItemFolder => ({ path, worktree: join(path, "repo"), artifacts: join(path, "artifacts"), branch });

/** `<tracker>/<number>-<slug>`, the slug being the title in lowercase words joined by hyphens. */
export function branchName({ tracker, number, title }: Pick<Item, "tracker" | "number" | "title">): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 50)
    .replace(/^-+|-+$/g, "");
  return slug ? `${tracker}/${number}-${slug}` : `${tracker}/${number}`;
}

/** The folder's worktree, or null when it's gone. */
async function existingWorktree(folder: SavedFolder): Promise<string | null> {
  const { worktree } = folderAt(folder.path, folder.branch);
  return (await exists(worktree)) ? worktree : null;
}

const exists = (path: string) => stat(path).then(() => true, () => false);
