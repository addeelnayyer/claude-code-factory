import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A throwaway temp folder holding real git clones; `cleanup()` deletes it all. */
export function createScratch() {
  const root = mkdtempSync(join(tmpdir(), "cco-git-"));

  function git(cwd: string, ...args: string[]) {
    const p = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" });
    if (!p.success) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
    return p.stdout.toString().trim();
  }

  let commits = 0;
  /**
   * A commit in the working tree at `cwd`, adding a file of its own so it holds changes (an empty one is lost by nothing),
   * along with whatever is staged.
   */
  function commit(cwd: string, message: string) {
    const file = `commit-${++commits}.txt`;
    writeFileSync(join(cwd, file), message);
    git(cwd, "add", file);
    return git(cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", message);
  }

  return {
    root,
    /** Creates a plain directory inside the scratch folder. */
    dir(name: string) {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      return path;
    },
    /** A clone with one commit on `main` and the given `origin` URL. */
    clone(name: string, origin: string | null) {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      git(path, "init", "--quiet", "--initial-branch=main");
      commit(path, "init");
      if (origin) git(path, "remote", "add", "origin", origin);
      return path;
    },
    /** An empty bare repo, to push to as if it were the remote. */
    bare(name: string) {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      git(path, "init", "--quiet", "--bare", "--initial-branch=main");
      return path;
    },
    git,
    commit,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
