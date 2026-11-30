import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIGRATIONS, openDatabase } from "../src/server/db.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

// Each test runs dozens of real git commands, including pushes.
setDefaultTimeout(30_000);

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

const ORIGIN = "https://dev.azure.com/contoso/Web/_git/web-app";
const BRANCH = "ado/1-login-page";

/**
 * A clone whose `origin` (the ADO URL) really pushes to a bare repo, with `main` pushed, and a Pipeline Analyze → Review.
 * Work Item 1 has been moved into Analyze and, its Runs finished, advanced on its own to Review, so it has a Work Item
 * Folder and sits in the last Bucket.
 */
async function setUp({ onDisk = false } = {}) {
  scratch = createScratch();
  const dbPath = onDisk ? join(scratch.root, "app.sqlite") : undefined;
  h = await createHarness({ dbPath });
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
  );
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const remote = scratch.bare("remote.git");
  const clone = scratch.clone("web-app", ORIGIN);
  scratch.git(clone, "config", `url.${remote}.insteadOf`, ORIGIN);
  scratch.git(clone, "push", "--quiet", "origin", "main");
  const worktreeRoot = join(scratch.root, "worktrees");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath: clone, baseBranch: "main", worktreeRoot });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const buckets: number[] = [];
  for (const name of ["Analyze", "Review"]) {
    buckets.push((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name, prompt: `${name} {workItem}.` })).body.id);
    await h.review(buckets.at(-1)!);
  }
  await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });
  await ranTwice(1);
  const folder = join(worktreeRoot, "ado-1");
  return { clone, remote, folder, worktree: join(folder, "repo"), buckets: buckets as [number, number], dbPath };
}

/** Waits until the Work Item has run in Analyze and then, advanced, in Review, and both Runs have ended. */
const ranTwice = (workItemId: number) => h.endedRuns(workItemId, 2, 10_000);
const commit = (cwd: string, message: string) => scratch.commit(cwd, message);
const refs = (repo: string) => scratch.git(repo, "for-each-ref", "--format=%(refname) %(objectname)");
/** Clean Up, confirming the loss of `confirmed` (what the losses preview showed), or of nothing. */
const cleanUp = (workItemId: number, confirmed?: object) => h.post(`/api/work-items/${workItemId}/clean-up`, confirmed);
const losses = (workItemId: number) => h.get(`/api/work-items/${workItemId}/clean-up`);
const head = (worktree: string) => scratch.git(worktree, "rev-parse", "HEAD");
/** Takes the worktree off its branch onto a detached HEAD, at `at` or where it is. */
const detach = (worktree: string, at = "HEAD") => scratch.git(worktree, "checkout", "--quiet", "--detach", at);
/** The losses preview's checkout for a worktree detached where it is now. */
const detachedAt = (worktree: string) => ({ name: scratch.git(worktree, "rev-parse", "--short", "HEAD"), detached: true });
/** A commit in the worktree that writes `content` to `file`. */
function change(worktree: string, file: string, content: string) {
  writeFileSync(join(worktree, file), content);
  scratch.git(worktree, "add", file);
  commit(worktree, `${file}: ${content}`);
}
/**
 * Pushes the Work Item's branch, squash-merges it into the remote's main from another clone, and deletes the remote branch
 * and the clone's remote-tracking ref for it, as GitHub does on merge and a pruning fetch does after. The clone doesn't
 * fetch main, so only a fresh fetch sees the merge.
 */
function squashMergeOnRemote(remote: string, clone: string, worktree: string) {
  scratch.git(worktree, "push", "--quiet", "origin", BRANCH);
  const other = join(scratch.root, "other");
  scratch.git(scratch.root, "clone", "--quiet", remote, other);
  scratch.git(other, "merge", "--quiet", "--squash", `origin/${BRANCH}`);
  commit(other, "Squash-merged");
  scratch.git(other, "push", "--quiet", "origin", "main", `:${BRANCH}`);
  scratch.git(clone, "update-ref", "-d", `refs/remotes/origin/${BRANCH}`);
}
const board = async () => (await h.get("/api/board")).body;
const backlogIds = async () => (await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id);

describe("Clean Up", () => {
  test("deletes the Work Item Folder, prunes the worktree and deletes the local branch; the Work Item leaves the Pipeline", async () => {
    const { clone, folder, worktree } = await setUp();
    writeFileSync(join(folder, "artifacts", "report.md"), "done");
    commit(worktree, "work");
    scratch.git(worktree, "push", "--quiet", "origin", BRANCH);

    const res = await cleanUp(1);

    expect(res.status).toBe(200);
    expect(existsSync(folder)).toBe(false);
    expect(scratch.git(clone, "worktree", "list", "--porcelain")).not.toContain(join("ado-1", "repo"));
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
    expect((await board()).pipelines[0].buckets[1].workItems).toEqual([]);
    expect(await backlogIds()).toContain(1);
  });

  test("never deletes or changes anything remote", async () => {
    const { clone, remote, worktree } = await setUp();
    commit(worktree, "work");
    scratch.git(worktree, "push", "--quiet", "origin", BRANCH);
    const before = refs(remote);
    expect(before).toContain(`refs/heads/${BRANCH}`);

    expect((await cleanUp(1)).status).toBe(200);

    expect(refs(remote)).toBe(before);
    expect(scratch.git(clone, "for-each-ref", "refs/remotes")).toContain(`refs/remotes/origin/${BRANCH}`);
  });

  test("goes ahead without a confirmation once the Work Item's branch is squash-merged on the remote", async () => {
    const { clone, remote, folder, worktree } = await setUp();
    change(worktree, "login.ts", "done");
    squashMergeOnRemote(remote, clone, worktree);

    expect((await cleanUp(1)).status).toBe(200);
    expect(existsSync(folder)).toBe(false);
  });

  test("succeeds for a branch with no commits of its own", async () => {
    const { folder } = await setUp();
    expect((await cleanUp(1)).status).toBe(200);
    expect(existsSync(folder)).toBe(false);
  });

  test("deletes unpushed commits along with the branch", async () => {
    const { clone, folder, worktree } = await setUp();
    commit(worktree, "pushed");
    scratch.git(worktree, "push", "--quiet", "origin", BRANCH);
    commit(worktree, "not pushed");

    expect((await cleanUp(1, (await losses(1)).body)).status).toBe(200);

    expect(existsSync(folder)).toBe(false);
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
    expect((await board()).pipelines[0].buckets[1].workItems).toEqual([]);
  });

  test("deletes uncommitted changes along with the worktree", async () => {
    const { clone, folder, worktree } = await setUp();
    writeFileSync(join(worktree, "notes.txt"), "draft");

    expect((await cleanUp(1, (await losses(1)).body)).status).toBe(200);

    expect(existsSync(folder)).toBe(false);
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
  });

  test("refuses to delete work the user hasn't confirmed losing, and leaves everything in place", async () => {
    const { clone, folder, worktree } = await setUp();
    commit(worktree, "seen");
    const seen = (await losses(1)).body;
    commit(worktree, "made after the user looked");
    const refused = { status: 409, body: { error: "#1 has more work to lose than you confirmed. Look at what Clean Up would delete again." } };

    expect(await cleanUp(1, seen)).toEqual(refused);
    expect(await cleanUp(1)).toEqual(refused);
    writeFileSync(join(worktree, "notes.txt"), "draft");
    expect(await cleanUp(1, { ...seen, unpushedCommits: (await losses(1)).body.unpushedCommits })).toEqual(refused);

    expect(existsSync(join(worktree, "notes.txt"))).toBe(true);
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toContain(BRANCH);
    expect(existsSync(folder)).toBe(true);
    expect((await cleanUp(1, (await losses(1)).body)).status).toBe(200);
  });

  test("refuses a confirmation that isn't a list of files and commits", async () => {
    await setUp();
    expect(await cleanUp(1, { uncommittedFiles: "all" })).toEqual({ status: 400, body: { error: "Say which uncommitted files and unpushed commits to delete." } });
  });

  describe("when a Run left the worktree off the Work Item's branch", () => {
    test("loses nothing on a detached copy of the remote base branch, and still deletes everything local but nothing remote", async () => {
      const { clone, remote, folder, worktree } = await setUp();
      commit(worktree, "work");
      scratch.git(worktree, "push", "--quiet", "origin", BRANCH);
      detach(worktree, "origin/main");
      const before = refs(remote);

      expect(await losses(1)).toEqual({ status: 200, body: { branch: BRANCH, checkout: detachedAt(worktree), uncommittedFiles: [], unpushedCommits: [] } });
      expect((await cleanUp(1)).status).toBe(200);

      expect(existsSync(folder)).toBe(false);
      expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
      expect((await h.get("/api/work-items/1/runs")).body.runs).toEqual([]);
      expect(await backlogIds()).toContain(1);
      expect(refs(remote)).toBe(before);
    });

    test("names a commit made on a detached HEAD, and deletes it only once it's confirmed", async () => {
      const { folder, worktree } = await setUp();
      detach(worktree);
      commit(worktree, "on a detached HEAD");
      const detached = { sha: head(worktree), subject: "on a detached HEAD" };

      const preview = await losses(1);
      expect(preview).toEqual({ status: 200, body: { branch: BRANCH, checkout: detachedAt(worktree), uncommittedFiles: [], unpushedCommits: [detached] } });
      expect(await cleanUp(1)).toEqual({ status: 409, body: { error: "#1 has more work to lose than you confirmed. Look at what Clean Up would delete again." } });
      expect(existsSync(folder)).toBe(true);
      expect((await cleanUp(1, preview.body)).status).toBe(200);
      expect(existsSync(folder)).toBe(false);
    });

    test("still names a commit made on a detached HEAD once the Work Item's branch is gone", async () => {
      const { clone, worktree } = await setUp();
      detach(worktree);
      commit(worktree, "on a detached HEAD");
      scratch.git(clone, "branch", "--quiet", "-D", BRANCH);

      expect((await losses(1)).body.unpushedCommits).toEqual([{ sha: head(worktree), subject: "on a detached HEAD" }]);
    });

    test("doesn't name a commit made on a new local branch, which survives Clean Up", async () => {
      const { clone, worktree } = await setUp();
      scratch.git(worktree, "checkout", "--quiet", "-b", "side");
      commit(worktree, "on a new branch");
      const sha = head(worktree);

      expect((await losses(1)).body).toMatchObject({ checkout: { name: "side", detached: false }, unpushedCommits: [] });
      expect((await cleanUp(1)).status).toBe(200);
      expect(scratch.git(clone, "rev-parse", "refs/heads/side")).toBe(sha);
    });

    test("names its uncommitted changes, deleting them only once they're confirmed", async () => {
      const { worktree } = await setUp();
      detach(worktree, "origin/main");
      writeFileSync(join(worktree, "notes.txt"), "draft");

      expect((await losses(1)).body.uncommittedFiles).toEqual(["notes.txt"]);
      expect((await cleanUp(1)).status).toBe(409);
      expect((await cleanUp(1, (await losses(1)).body)).status).toBe(200);
    });

    test("still cleans up when the Work Item Folder was deleted by hand", async () => {
      const { clone, folder, worktree } = await setUp();
      detach(worktree, "origin/main");
      rmSync(folder, { recursive: true });

      expect(await losses(1)).toEqual({ status: 200, body: { branch: BRANCH, checkout: null, uncommittedFiles: [], unpushedCommits: [] } });
      expect((await cleanUp(1)).status).toBe(200);
      expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
    });
  });

  test("refuses when a Run starts while it checks the worktree, and leaves the Work Item in its Pipeline", async () => {
    await setUp();
    h.claude.hold();
    const pending = cleanUp(1);
    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);

    expect((await pending).body.error).toBe("#1 has a Run in progress in Review. Wait for it to end.");
    (await h.claude.nextRun(10_000)).succeed();
    expect((await h.settledRun(1, 10_000)).status).toBe("finished");
    expect((await board()).pipelines[0].buckets[1].workItems.map((w: { id: number }) => w.id)).toEqual([1]);
  });

  describe("while it deletes the folder and branch", () => {
    /** Holds Clean Up in `git branch -D` until the lock on the branch is released; resolves once the folder is gone. */
    async function startHeldCleanUp(clone: string, folder: string) {
      const lock = join(clone, ".git", "refs", "heads", `${BRANCH}.lock`);
      scratch.git(clone, "config", "core.filesRefLockTimeout", "20000");
      writeFileSync(lock, "");
      const pending = cleanUp(1);
      while (existsSync(folder)) await Bun.sleep(5);
      return { pending, release: () => rmSync(lock) };
    }
    const LOCKED = "#1 is being cleaned up. Wait for Clean Up to end.";

    test("refuses a Retry or a move, keeping the Work Item on the board until it's done", async () => {
      const { clone, folder, buckets } = await setUp();
      const { pending, release } = await startHeldCleanUp(clone, folder);

      expect(await h.post("/api/work-items/1/retry")).toEqual({ status: 409, body: { error: LOCKED } });
      expect(await h.put("/api/work-items/1/placement", { bucketId: buckets[0] })).toEqual({ status: 409, body: { error: LOCKED } });
      expect((await cleanUp(1)).body.error).toBe(LOCKED);
      const [item] = (await board()).pipelines[0].buckets[1].workItems;
      expect(item).toMatchObject({ id: 1, cleaningUp: true });
      expect(await backlogIds()).not.toContain(1);

      release();
      expect((await pending).status).toBe(200);
      expect((await board()).pipelines[0].buckets[1].workItems).toEqual([]);
      expect(await backlogIds()).toContain(1);
      expect((await h.get("/api/work-items/1/runs")).body.runs).toEqual([]);
    });

    test("keeps the Work Item cached when a Backlog refresh no longer returns it, then drops it with the rest", async () => {
      const { clone, folder } = await setUp();
      const { pending, release } = await startHeldCleanUp(clone, folder);
      h.ado.update(1, { state: "Closed" });

      expect((await h.post("/api/backlog/refresh")).status).toBe(200);
      expect(await backlogIds()).toEqual([2]);
      expect((await board()).pipelines[0].buckets[1].workItems).toEqual([expect.objectContaining({ id: 1, outOfScope: true, cleaningUp: true })]);
      release();
      expect((await pending).status).toBe(200);
      // Out of scope, it doesn't wait for the next refresh to leave the cache.
      expect(await backlogIds()).toEqual([2]);
      expect((await board()).pipelines[0].buckets[1].workItems).toEqual([]);
    });
  });

  test("leaves the Work Item in its Bucket, with its Runs, when git fails", async () => {
    const { clone } = await setUp();
    const lock = join(clone, ".git", "refs", "heads", `${BRANCH}.lock`);
    writeFileSync(lock, "");

    const res = await cleanUp(1);

    expect(res.status).toBe(500);
    expect(res.body.error).toContain(`cannot lock ref 'refs/heads/${BRANCH}'`);
    const [item] = (await board()).pipelines[0].buckets[1].workItems;
    expect(item).toMatchObject({ id: 1, cleaningUp: false });
    expect((await h.get("/api/work-items/1/runs")).body.runs).toHaveLength(2);
    expect(await backlogIds()).not.toContain(1);

    rmSync(lock);
    expect((await cleanUp(1)).status).toBe(200);
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
    expect((await board()).pipelines[0].buckets[1].workItems).toEqual([]);
  });

  test("works from any Bucket, not only the last", async () => {
    const { clone, buckets } = await setUp();
    h.claude.hold();
    await h.put("/api/work-items/2/placement", { bucketId: buckets[0] });
    (await h.claude.nextRun(10_000)).exit("Claude exited with code 1."); // a failed Run leaves #2 in Analyze
    await h.settledRun(2, 10_000);

    expect((await cleanUp(2)).status).toBe(200);

    expect((await board()).pipelines[0].buckets[0].workItems).toEqual([]);
    expect(scratch.git(clone, "branch", "--list", "ado/2-logout")).toBe("");
    expect(await backlogIds()).toContain(2);
  });

  test("is refused while a Run is active", async () => {
    await setUp();
    h.claude.hold();
    await h.post("/api/work-items/1/retry");
    const run = await h.claude.nextRun();
    expect((await cleanUp(1)).body.error).toBe("#1 has a Run in progress in Review. Wait for it to end.");
    run.succeed();
    await h.settledRun(1, 10_000);

    expect((await h.post("/api/work-items/999/clean-up")).status).toBe(404);
    await cleanUp(1);
    expect((await cleanUp(1)).body.error).toBe("#1 isn't in a Pipeline.");
  });

  test("still cleans up when the Work Item Folder was already deleted by hand", async () => {
    const { clone, folder } = await setUp();
    scratch.git(clone, "worktree", "remove", join(folder, "repo"));

    expect((await cleanUp(1)).status).toBe(200);
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
  });

  test("lets a cleaned-up Work Item start over with a fresh folder and branch", async () => {
    const { worktree, buckets } = await setUp();
    expect((await cleanUp(1)).status).toBe(200);

    await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });
    expect((await ranTwice(1)).map(r => r.status)).toEqual(["finished", "finished"]);
    expect(realpathSync(scratch.git(worktree, "rev-parse", "--show-toplevel"))).toBe(realpathSync(worktree));
    expect(h.claude.specs.filter(s => s.prompt.startsWith("Analyze")).at(-1)!.resumeSessionId).toBeNull();
  });

  test("deletes the Work Item's Runs, and their totals with them", async () => {
    await setUp();
    expect((await h.get("/api/work-items/1/runs")).body.totals).toMatchObject({ runCount: 2 });
    expect((await cleanUp(1)).status).toBe(200);
    expect((await h.get("/api/work-items/1/runs")).body).toEqual({ runs: [], totals: null });
  });
});

describe("What Clean Up would lose", () => {
  test("is nothing once everything is committed and pushed", async () => {
    const { worktree } = await setUp();
    commit(worktree, "work");
    scratch.git(worktree, "push", "--quiet", "origin", BRANCH);

    expect(await losses(1)).toEqual({ status: 200, body: { branch: BRANCH, checkout: null, uncommittedFiles: [], unpushedCommits: [] } });
  });

  test("names the uncommitted files and the commits on no remote, newest first", async () => {
    const { worktree } = await setUp();
    commit(worktree, "pushed");
    scratch.git(worktree, "push", "--quiet", "origin", BRANCH);
    commit(worktree, "first unpushed");
    const first = head(worktree);
    commit(worktree, "second unpushed");
    const second = head(worktree);
    writeFileSync(join(worktree, "notes.txt"), "draft");

    expect(await losses(1)).toEqual({
      status: 200,
      body: {
        branch: BRANCH,
        checkout: null,
        uncommittedFiles: ["notes.txt"],
        unpushedCommits: [
          { sha: second, subject: "second unpushed" },
          { sha: first, subject: "first unpushed" },
        ],
      },
    });
  });

  test("doesn't name commits on the Work Item's branch that another local branch also holds", async () => {
    const { clone, worktree } = await setUp();
    commit(worktree, "merged locally");
    scratch.git(clone, "branch", "dev", BRANCH);
    commit(worktree, "only on the branch");

    expect((await losses(1)).body.unpushedCommits).toEqual([{ sha: head(worktree), subject: "only on the branch" }]);
  });

  test("doesn't name commits whose changes the remote's base branch already has, as after a squash merge", async () => {
    const { clone, remote, worktree } = await setUp();
    change(worktree, "login.ts", "first");
    change(worktree, "login.ts", "second");
    squashMergeOnRemote(remote, clone, worktree);

    expect((await losses(1)).body.unpushedCommits).toEqual([]);
  });

  test("still names commits made after the squash merge", async () => {
    const { clone, remote, worktree } = await setUp();
    change(worktree, "login.ts", "merged");
    squashMergeOnRemote(remote, clone, worktree);
    change(worktree, "login.ts", "after the merge");

    expect((await losses(1)).body.unpushedCommits).toEqual([{ sha: head(worktree), subject: "login.ts: after the merge" }]);
  });

  test("is refused for a Work Item not in a Pipeline, or unknown", async () => {
    await setUp();
    expect(await losses(2)).toEqual({ status: 409, body: { error: "#2 isn't in a Pipeline." } });
    expect((await losses(999)).status).toBe(404);
  });
});

describe("A cleaned-up Work Item leaves the cache like any other Backlog Work Item", () => {
  test("when ADO no longer returns it on refresh", async () => {
    await setUp();
    expect((await cleanUp(1)).status).toBe(200);
    h.ado.update(1, { state: "Closed" });

    expect((await h.post("/api/backlog/refresh")).status).toBe(200);
    expect(await backlogIds()).toEqual([2]);
  });

  test("when its State is set to a closed one from the drawer", async () => {
    await setUp();
    expect((await cleanUp(1)).status).toBe(200);
    h.ado.setStates("Web", "User Story", [{ name: "Active", closed: false }, { name: "Closed", closed: true }]);

    const res = await h.put("/api/work-items/1/state", { state: "Closed" });

    expect(res.status).toBe(200);
    expect(res.body.leftBacklog).toBe(true);
    expect(await backlogIds()).toEqual([2]);
  });

  test("when Settings stop covering its project", async () => {
    await setUp();
    expect((await cleanUp(1)).status).toBe(200);

    expect((await h.configure(["Api"])).status).toBe(200);
    expect(await backlogIds()).not.toContain(1);
  });

  test("after Clean Up left its Runs behind in an older version", async () => {
    const { dbPath } = await setUp({ onDisk: true });
    await h.close();
    // What Clean Up used to do: take the Work Item out of its Pipeline and forget its folder, but keep its Runs. Then the
    // migration that deletes such Runs, as upgrading runs it.
    const old = openDatabase(dbPath!);
    old.exec("DELETE FROM placement WHERE work_item_id = 1; DELETE FROM work_item_folder WHERE work_item_id = 1;");
    old.exec(MIGRATIONS.find(m => m.startsWith("DELETE FROM run WHERE work_item_id NOT IN"))!);
    old.close();

    h = await createHarness({ dbPath });
    h.ado.add({ id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" }); // #1 is closed

    expect((await h.post("/api/backlog/refresh")).status).toBe(200);
    expect(await backlogIds()).toEqual([2]);
  });
});
