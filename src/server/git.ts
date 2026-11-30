// Local git clones and their worktrees, through the git CLI.

/** Runs git, its output exactly as git wrote it. */
async function gitExactly(cwd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { ok: code === 0, out, err: err.trim() };
}

/** Runs git; the output keeps its leading whitespace, which is significant in porcelain formats. */
async function git(cwd: string, ...args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  const r = await gitExactly(cwd, args);
  return { ...r, out: r.out.trimEnd() };
}

/** Runs a git command that must succeed, throwing GitError with git's message when it doesn't; its output is exact. */
async function mustGitExactly(cwd: string, args: string[]): Promise<string> {
  const r = await gitExactly(cwd, args);
  if (!r.ok) throw new GitError(`git ${args[0]} failed in ${cwd}: ${r.err || "no details"}`);
  return r.out;
}

/** Runs a git command that must succeed, throwing GitError with git's message when it doesn't. */
const mustGit = async (cwd: string, ...args: string[]) => (await mustGitExactly(cwd, args)).trimEnd();

/** A git command that had to succeed didn't; the message is safe to show the user. */
export class GitError extends Error {}

/** Fetches the branches from `origin` into their remote-tracking refs (`origin/<branch>`), even when they were force-pushed. */
export async function fetchBranches(clone: string, branches: string[]) {
  const r = await git(clone, "fetch", "--quiet", "origin", ...branches.map(b => `+refs/heads/${b}:refs/remotes/origin/${b}`));
  if (!r.ok) throw new GitError(`Couldn't fetch ${branches.join(" and ")} from origin in ${clone}: ${r.err || "no details"}`);
}

/**
 * Fetches `branch` from `origin` like fetchBranches, but quietly gives up when the remote can't be reached within `ms`, or
 * wants credentials typed in.
 */
export async function fetchBranchIfReachable(clone: string, branch: string, ms = 10_000) {
  const args = ["git", "fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`];
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  await Bun.spawn(args, { cwd: clone, stdin: "ignore", stdout: "ignore", stderr: "ignore", env, timeout: ms }).exited;
}

/** The full SHA of the commit `ref` names in the clone. Throws GitError when it names none. */
export const commitOf = (clone: string, ref: string) => mustGit(clone, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);

/** Whether the clone has the commit. */
export const hasCommit = async (clone: string, sha: string) => (await git(clone, "cat-file", "-e", `${sha}^{commit}`)).ok;

/**
 * Puts the worktree at `path` on `commit`, detached from any branch, adding it to the clone at `clone` when it's missing. An
 * existing one is reused as a throwaway checkout: whatever it had changed, untracked files included, is discarded first, so a
 * file the last Run left behind (such as a tool's cache stamp) can't block the checkout. Ignored files stay.
 */
export async function detachWorktree(clone: string, path: string, commit: string, exists: boolean) {
  if (exists) {
    await mustGit(path, "checkout", "--quiet", "--force", "--detach", commit);
    return void (await mustGit(path, "clean", "--quiet", "-fd"));
  }
  await mustGit(clone, "worktree", "prune"); // forget worktrees whose folders were deleted
  await mustGit(clone, "worktree", "add", "--quiet", "--detach", path, commit);
}

/** The lines a diff from one commit to another adds or changes, per file by its path at the later one, as 1-based ranges. */
export type ChangedLines = Map<string, [first: number, last: number][]>;

/** Whether `commit` is in the history of `to`, in the repository at `cwd`. */
export async function isAncestor(cwd: string, commit: string, to: string): Promise<boolean> {
  return (await git(cwd, "merge-base", "--is-ancestor", commit, to)).ok;
}

/**
 * Whether `head` changes anything since its merge-base with `base` (`git diff base...head`), in the repository at `cwd`.
 * Throws GitError when git can't tell, as when the two share no history.
 */
export async function differsFromMergeBase(cwd: string, base: string, head: string): Promise<boolean> {
  const p = Bun.spawn(["git", "diff", "--quiet", `${base}...${head}`], { cwd, stdout: "ignore", stderr: "pipe", stdin: "ignore" });
  const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
  if (code === 0 || code === 1) return code === 1;
  throw new GitError(`git diff failed in ${cwd}: ${err.trim() || "no details"}`);
}

/**
 * The lines of each of `files` that the diff from `from` to `to` adds or changes, in the repository at `cwd`; a file it
 * doesn't touch has none. A renamed file counts as wholly new.
 */
export async function changedLines(cwd: string, from: string, to: string, files: Iterable<string>): Promise<ChangedLines> {
  const changed: ChangedLines = new Map();
  await Promise.all(
    [...new Set(files)].map(async file => {
      const diff = await mustGit(cwd, "diff", "--no-color", "--no-renames", "--no-ext-diff", "--unified=0", from, to, "--", `:(literal)${file}`);
      // Only a hunk header starts with "@@": each line of the file's own content starts with "+", "-" or " ".
      const hunks = [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)];
      changed.set(
        file,
        hunks.flatMap(([, first, count = "1"]): [number, number][] => (count === "0" ? [] : [[Number(first), Number(first) + Number(count) - 1]])),
      );
    }),
  );
  return changed;
}

/** The top-level folder of the working tree containing `path`, or null when it isn't inside one. */
export async function workingTreeRoot(path: string): Promise<string | null> {
  const r = await git(path, "rev-parse", "--show-toplevel");
  return r.ok && r.out ? r.out : null;
}

/** The fetch URLs of every remote of the clone at `path`. */
export async function remoteUrls(path: string): Promise<string[]> {
  const r = await git(path, "config", "--get-regexp", String.raw`^remote\..*\.url$`);
  return r.ok ? r.out.split("\n").map(line => line.slice(line.indexOf(" ") + 1)) : [];
}

/**
 * The full ref of `branch` in the clone at `path`: a local branch, else a remote-tracking one (named as `origin/main`, or
 * just `main`). Null when there's none.
 */
export async function resolveBranch(path: string, branch: string): Promise<string | null> {
  // Symbolic refs, such as origin/HEAD, point at a branch rather than being one.
  const r = await git(path, "for-each-ref", "--format=%(refname)%00%(symref)", "refs/heads", "refs/remotes");
  if (!r.ok) return null;
  const refs = r.out.split("\n").flatMap(line => {
    const [ref = "", symref] = line.split("\0");
    return ref && !symref ? [ref] : [];
  });
  return (
    refs.find(ref => ref === `refs/heads/${branch}`) ??
    refs.find(ref => ref === `refs/remotes/${branch}`) ??
    refs.find(ref => ref.startsWith("refs/remotes/") && ref.split("/").slice(3).join("/") === branch) ??
    null
  );
}

/** Whether `branch` names a local or remote-tracking branch in the clone at `path` (see resolveBranch). */
export const branchExists = async (path: string, branch: string) => (await resolveBranch(path, branch)) !== null;

/**
 * Adds a worktree of the clone at `clone` in `path`, on the local branch `branch`. A missing branch is created from
 * `startRef` without tracking it, so a push never targets the base branch.
 */
export async function addWorktree(clone: string, path: string, branch: string, startRef: string) {
  await mustGit(clone, "worktree", "prune"); // forget worktrees whose folders were deleted
  if (await hasLocalBranch(clone, branch)) await mustGit(clone, "worktree", "add", "--quiet", path, branch);
  else await mustGit(clone, "worktree", "add", "--quiet", "--no-track", "-b", branch, path, startRef);
}

/** Whether `branch` is a local branch of the clone at `path` (unlike branchExists, remote-tracking ones don't count). */
const hasLocalBranch = async (path: string, branch: string) =>
  (await git(path, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`)).ok;

/** One commit, by its full SHA and the subject line of its message. */
export type Commit = { sha: string; subject: string };

/**
 * The commits that deleting the local branch `branch` and the worktree at `worktree` would lose: those on the branch or the
 * worktree's HEAD that no remote-tracking branch and no other local branch holds, and whose changes `base` (a ref, such as
 * the remote's base branch) doesn't already have, as after a squash merge, with every commit before them; newest first. A missing branch or worktree
 * (null) adds none, and a null `base` lets no commit off.
 */
export async function lostCommits(clone: string, branch: string, worktree: string | null, base: string | null): Promise<Commit[]> {
  const [hasBranch, head] = await Promise.all([hasLocalBranch(clone, branch), worktree && headCommit(worktree)]);
  const tips = [...(hasBranch ? [`refs/heads/${branch}`] : []), ...(head ? [head] : [])];
  if (tips.length === 0) return [];
  const out = await mustGit(clone, "log", "--format=%H %s", ...tips, "--not", `--exclude=${branch}`, "--branches", "--remotes");
  const unreached = out
    .split("\n")
    .filter(Boolean)
    .map(line => ({ sha: line.slice(0, line.indexOf(" ")), subject: line.slice(line.indexOf(" ") + 1) }));
  if (!base || unreached.length === 0) return unreached;
  const baseTree = await mustGit(clone, "rev-parse", `${base}^{tree}`);
  const landing = await Promise.all(unreached.map(c => mergeChangesNothing(clone, base, c.sha, baseTree)));
  const landed = unreached.filter((_, i) => landing[i]).map(c => c.sha);
  if (landed.length === 0) return unreached;
  // A landed commit's ancestors landed with it, even ones whose changes a later commit rewrote.
  const withAncestors = new Set((await mustGit(clone, "rev-list", ...landed)).split("\n"));
  return unreached.filter(c => !withAncestors.has(c.sha));
}

/** Whether merging `commit` into `base`, whose tree is `baseTree`, would leave it as it is: it already has those changes. */
async function mergeChangesNothing(clone: string, base: string, commit: string, baseTree: string) {
  // A conflict exits non-zero, so changes `base` has since rewritten count as not there.
  const merged = await git(clone, "merge-tree", "--write-tree", base, commit);
  return merged.ok && merged.out.split("\n")[0] === baseTree;
}

/** What a working tree has checked out: a local branch by name, or a detached HEAD by its short commit. */
export type Checkout = { name: string; detached: boolean };

/** What the working tree at `path` has checked out. */
export async function checkoutOf(path: string): Promise<Checkout> {
  const branch = await git(path, "symbolic-ref", "--quiet", "--short", "HEAD");
  if (branch.ok) return { name: branch.out, detached: false };
  return { name: await mustGit(path, "rev-parse", "--short", "HEAD"), detached: true };
}

/** The SHA of the commit HEAD is on in the working tree at `path`. */
const headCommit = (path: string) => mustGit(path, "rev-parse", "--verify", "HEAD");

/** Forgets worktrees whose folders are gone. */
export const pruneWorktrees = (clone: string) => mustGit(clone, "worktree", "prune");

/** Forgets worktrees whose folders are gone, then deletes the local branch `branch` if it exists. Never touches remotes. */
export async function deleteLocalBranch(clone: string, branch: string) {
  await mustGit(clone, "worktree", "prune");
  if (await hasLocalBranch(clone, branch)) await mustGit(clone, "branch", "--quiet", "-D", branch);
}

/** One changed path in a worktree, with its two-letter `git status --short` code trimmed (`M`, `??`, …). */
export type ChangedFile = { status: string; path: string };

/** The uncommitted changes in the worktree at `path`, untracked files included and ignored ones not. */
export async function uncommittedChanges(path: string): Promise<ChangedFile[]> {
  const out = await mustGit(path, "status", "--porcelain=v1", "-z", "--untracked-files=all");
  const entries = out.split("\0").filter(Boolean);
  const files: ChangedFile[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    files.push({ status: entry.slice(0, 2).trim(), path: entry.slice(3) });
    if (entry[0] === "R" || entry[0] === "C") i++; // a rename's original path follows it
  }
  return files;
}

/** The worktree's uncommitted changes against HEAD as one unified diff, with untracked files shown as added. */
export async function uncommittedDiff(path: string, files: ChangedFile[]): Promise<string> {
  const diffs = await Promise.all([
    mustGit(path, "diff", "HEAD"),
    // --no-index exits with 1 when the files differ, which they always do here.
    ...files.filter(f => f.status === "??").map(f => git(path, "diff", "--no-index", "--", "/dev/null", f.path).then(r => r.out)),
  ]);
  return diffs.filter(Boolean).join("\n");
}

/** Throws away every uncommitted change in the worktree at `path`, untracked files included; ignored files stay. */
export async function discardChanges(path: string) {
  await mustGit(path, "reset", "--quiet", "--hard", "HEAD");
  await mustGit(path, "clean", "--quiet", "-fd");
}

/** Commits every change in the worktree at `path`, untracked files included, skipping hooks. */
export async function commitAll(path: string, message: string) {
  await mustGit(path, "add", "--all");
  await mustGit(path, "commit", "--quiet", "--no-verify", "-m", message);
}

/**
 * Where the file named `name` is in the tree of `ref` (as `origin/main`), and its exact text: the one at the root when
 * there is one, else the shallowest, then the first by path. Null when the tree has none. Throws GitError when git can't
 * read the tree.
 */
export async function findFileAt(clone: string, ref: string, name: string): Promise<{ path: string; text: string } | null> {
  const paths = (await mustGit(clone, "ls-tree", "-r", "--name-only", "-z", ref)).split("\0").filter(p => p === name || p.endsWith(`/${name}`));
  const depth = (p: string) => p.split("/").length;
  const path = paths.sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))[0];
  if (path === undefined) return null;
  return { path, text: await mustGitExactly(clone, ["show", `${ref}:${path}`]) };
}
