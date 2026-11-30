import type { Database } from "bun:sqlite";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { adoRepoKey } from "./ado/remote-url.ts";
import { branchExists, remoteUrls, workingTreeRoot } from "./git.ts";
import { githubRepoKey } from "./github/remote-url.ts";
import { refuse, type ChangeResult, type Refusal } from "./result.ts";
import type { Settings } from "./settings.ts";
import { TRACKER_NAMES, type Tracker, type TrackerGateways } from "./tracker.ts";

/**
 * A Repo Binding as the user enters it: the repo's Tracker, its project and repo there, and the local clone. A GitHub
 * repository (`owner/repo`) is its own project, so for GitHub the project is taken from the repo.
 */
export type RepoBindingInput = { tracker: Tracker; project: string; repo: string; localPath: string; baseBranch: string; worktreeRoot: string };
/** A saved Repo Binding. */
export type RepoBinding = RepoBindingInput & { id: number };

export type SaveResult = ChangeResult<{ binding: RepoBinding }>;

const COLUMNS = "id, tracker, project, repo, local_path AS localPath, base_branch AS baseBranch, worktree_root AS worktreeRoot";

export function listRepoBindings(db: Database): RepoBinding[] {
  return db.query(`SELECT ${COLUMNS} FROM repo_binding ORDER BY project, repo`).all() as RepoBinding[];
}

/** The repo a Repo Binding is for, as its Tracker spells it, and what tells that a clone's remote points at it. */
type BoundRepo = { project: string; repo: string; remote: string; matches: (url: string) => boolean };

/**
 * Creates a Repo Binding for a repo in an ADO organization's project or for a GitHub repository in Settings, or replaces
 * the one with `id`, once its Tracker and the local clone confirm it's usable. Throws TrackerError when ADO can't be asked.
 * `organization` is asked for only for an ADO repo, and may refuse by throwing.
 */
export async function saveRepoBinding(
  db: Database,
  trackers: TrackerGateways,
  settings: Pick<Settings, "repositories"> & { organization: () => string },
  id: number | null,
  input: RepoBindingInput,
): Promise<SaveResult> {
  if (id !== null) {
    const current = db.query("SELECT tracker, project FROM repo_binding WHERE id = ?").get(id) as { tracker: Tracker; project: string } | null;
    if (!current) return refuse(404, REPO_BINDING_NOT_FOUND);
    // A Pipeline's Tracker and project come from its Repo Binding, and the Work Items in it were checked against them.
    const pipeline = pipelineUsing(db, id);
    if (pipeline && (current.tracker !== input.tracker || current.project.toLowerCase() !== input.project.toLowerCase())) {
      return refuse(409, `The Pipeline ${pipeline} works in ${current.project} in ${TRACKER_NAMES[current.tracker]}, so this Repo Binding must stay there.`);
    }
  }

  const { localPath, baseBranch, worktreeRoot } = input;
  if (!(await isDirectory(localPath))) return invalid(`${localPath} doesn't exist or isn't a folder.`);
  const root = await workingTreeRoot(localPath);
  if (!root || root !== (await realpath(localPath))) return invalid(`${localPath} isn't a git clone.`);

  const found = input.tracker === "ado" ? await adoRepo(trackers, settings.organization(), input) : githubRepo(settings.repositories, input);
  if (typeof found === "string") return invalid(found);
  if (!(await remoteUrls(localPath)).some(found.matches)) {
    return invalid(`${localPath} isn't a clone of ${found.repo}: none of its remotes point to ${found.remote}.`);
  }
  if (!(await branchExists(localPath, baseBranch))) {
    return invalid(`${localPath} has no branch called ${baseBranch}, locally or on a remote. Fetch it first if it's new.`);
  }
  const rootError = await checkWorktreeRoot(worktreeRoot);
  if (rootError) return invalid(rootError);

  const sql =
    id === null
      ? "INSERT INTO repo_binding (tracker, project, repo, local_path, base_branch, worktree_root) VALUES (?, ?, ?, ?, ?, ?)"
      : "UPDATE repo_binding SET tracker = ?, project = ?, repo = ?, local_path = ?, base_branch = ?, worktree_root = ? WHERE id = ?";
  try {
    const values = [input.tracker, found.project, found.repo, localPath, baseBranch, worktreeRoot, ...(id === null ? [] : [id])];
    return { ok: true, binding: db.query(`${sql} RETURNING ${COLUMNS}`).get(...values) as RepoBinding };
  } catch (e) {
    if ((e as { code?: string }).code !== "SQLITE_CONSTRAINT_UNIQUE") throw e;
    return refuse(409, `${found.repo} already has a Repo Binding. Edit that one instead.`);
  }
}

/** The ADO repo in the project, as ADO spells it, or why there's none. */
async function adoRepo(trackers: TrackerGateways, organization: string, { project, repo: name }: RepoBindingInput): Promise<BoundRepo | string> {
  const repo = (await trackers.ado.listRepos({ tracker: "ado", scope: organization, project })).find(r => r.name.toLowerCase() === name.toLowerCase());
  if (!repo) return `${TRACKER_NAMES.ado} has no repo called ${name} in ${project}.`;
  const keys = new Set([adoRepoKey(repo.remoteUrl), adoRepoKey(repo.sshUrl)].filter(k => k !== null));
  return { project, repo: repo.name, remote: repo.remoteUrl, matches: url => keys.has(adoRepoKey(url) ?? "") };
}

/** The GitHub repository, as Settings spell it, or why it can't be bound. It is its own project. */
function githubRepo(repositories: string[], { repo: name }: RepoBindingInput): BoundRepo | string {
  const repo = repositories.find(r => r.toLowerCase() === name.toLowerCase());
  if (!repo) return `${name} isn't one of the GitHub repositories in Settings. Add it there first.`;
  const key = repo.toLowerCase();
  return { project: repo, repo, remote: `https://github.com/${repo}`, matches: url => githubRepoKey(url) === key };
}

/**
 * Deletes a Repo Binding, unless no Repo Binding has that ID or a Pipeline uses it.
 */
export function deleteRepoBinding(db: Database, id: number): ChangeResult {
  const pipeline = pipelineUsing(db, id);
  if (pipeline) return refuse(409, `The Pipeline ${pipeline} uses this Repo Binding. Delete the Pipeline first.`);
  const deleted = db.query("DELETE FROM repo_binding WHERE id = ?").run(id).changes > 0;
  return deleted ? { ok: true } : refuse(404, REPO_BINDING_NOT_FOUND);
}

/** The name of the first Pipeline tied to the Repo Binding, if any. */
function pipelineUsing(db: Database, id: number): string | null {
  return (db.query("SELECT name FROM pipeline WHERE repo_binding_id = ? ORDER BY id").get(id) as { name: string } | null)?.name ?? null;
}

export const REPO_BINDING_NOT_FOUND = "That Repo Binding doesn't exist.";

/** Why there's no Repo Binding with this ID, or null when there is one. */
export const refuseMissingRepoBinding = (db: Database, id: number): Refusal | null =>
  db.query("SELECT 1 FROM repo_binding WHERE id = ?").get(id) ? null : refuse(404, REPO_BINDING_NOT_FOUND);

const invalid = (error: string) => refuse(400, error);

type TextField = Exclude<keyof RepoBindingInput, "tracker">;

/** What the user enters for the repo, by Tracker; a GitHub repository is its own project, so GitHub asks for none. */
const REPO_FIELDS = {
  ado: { project: "an Azure DevOps project", repo: "an Azure DevOps repo" },
  github: { repo: "a GitHub repository (owner/repo)" },
} satisfies Record<Tracker, Partial<Record<"project" | "repo", string>>>;
/** What the user enters for the local clone, whatever the Tracker. */
const CLONE_FIELDS = {
  localPath: "the local clone's path",
  baseBranch: "a base branch",
  worktreeRoot: "a worktree root",
} satisfies Record<Exclude<TextField, "project" | "repo">, string>;

/**
 * Checks every field is there, and makes the paths absolute (`~` is the home folder). The Tracker is ADO unless given;
 * a GitHub repo is also its project.
 */
export function parseRepoBinding(input: unknown): RepoBindingInput | { error: string } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const tracker = raw.tracker ?? "ado";
  if (tracker !== "ado" && tracker !== "github") return { error: `${String(tracker)} isn't a Tracker. Choose Azure DevOps or GitHub.` };
  const b = { tracker } as RepoBindingInput;
  for (const [field, label] of Object.entries({ ...REPO_FIELDS[tracker], ...CLONE_FIELDS }) as [TextField, string][]) {
    const value = raw[field];
    if (typeof value !== "string" || !value.trim()) return { error: `Enter ${label}.` };
    b[field] = value.trim();
  }
  if (tracker === "github") b.project = b.repo;
  for (const field of ["localPath", "worktreeRoot"] as const) {
    const path = b[field].replace(/^~(?=$|\/)/, homedir());
    if (!isAbsolute(path)) return { error: `${b[field]} isn't an absolute path.` };
    b[field] = resolve(path);
  }
  return b;
}

/** The worktree root needn't exist yet, as long as its closest existing ancestor is a folder we can write to. */
async function checkWorktreeRoot(path: string): Promise<string | null> {
  let existing = path;
  let stats;
  while (!(stats = await stat(existing).catch(() => null))) existing = dirname(existing);
  if (!stats.isDirectory()) return `The worktree root ${path} isn't a folder.`;
  const writable = await access(existing, constants.W_OK).then(() => true, () => false);
  return writable ? null : `The worktree root ${path} isn't writable${existing === path ? "" : ` (${existing} isn't)`}.`;
}

const isDirectory = (path: string) => stat(path).then(s => s.isDirectory(), () => false);
