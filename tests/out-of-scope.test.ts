import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

// The Clean Up tests run real git commands, including pushes.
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
 * A clone whose `origin` pushes to a bare repo, a Pipeline Analyze → Implement, and Work Item 1 in Analyze after its Run
 * failed, so it has a Work Item Folder whose branch is pushed and stays there. Claude is held, so every later Run waits
 * for the test.
 */
async function setUp() {
  scratch = createScratch();
  h = await createHarness();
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
  for (const name of ["Analyze", "Implement"]) {
    buckets.push((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name, prompt: `${name} {workItem}.` })).body.id);
    await h.review(buckets.at(-1)!);
  }
  h.claude.hold();
  await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });
  (await h.claude.nextRun(10_000)).exit("Claude exited with code 1."); // a finished Run would move it on to Implement
  await h.settledRun(1, 10_000);
  const folder = join(worktreeRoot, "ado-1");
  scratch.git(join(folder, "repo"), "push", "--quiet", "origin", BRANCH);
  return { clone, folder, worktree: join(folder, "repo"), buckets: buckets as [number, number] };
}

const placed = async () => (await h.get("/api/board")).body.pipelines[0].buckets.flatMap((b: { workItems: unknown[] }) => b.workItems);
const backlogIds = async () => (await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id);
const cleanUp = (id: number, confirmed?: object) => h.post(`/api/work-items/${id}/clean-up`, confirmed);

describe("A Work Item in a Pipeline that ADO stops returning", () => {
  test("stays in its Bucket, marked out of scope, when it's closed", async () => {
    await setUp();
    h.ado.update(1, { state: "Closed" });

    expect((await h.post("/api/backlog/refresh")).status).toBe(200);

    expect(await placed()).toEqual([expect.objectContaining({ id: 1, outOfScope: true })]);
  });

  test("stays in its Bucket, marked out of scope, when it's reassigned", async () => {
    await setUp();
    h.ado.update(1, { assignedTo: "someone-else@example.com" });

    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id: 1, outOfScope: true })]);
  });

  test("is back in scope once ADO returns it again", async () => {
    await setUp();
    h.ado.update(1, { assignedTo: "someone-else@example.com" });
    await h.post("/api/backlog/refresh");
    h.ado.update(1, { assignedTo: h.ado.me, title: "Login page v2" });

    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id: 1, outOfScope: false, title: "Login page v2" })]);
  });

  test("can't move to another Bucket, so it changes nothing more in ADO", async () => {
    const { buckets } = await setUp();
    h.ado.update(1, { state: "Closed" });
    await h.post("/api/backlog/refresh");

    const res = await h.put("/api/work-items/1/placement", { bucketId: buckets[1] });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#1 is out of scope in Azure DevOps, so it can't move. Clean it Up instead.");
    expect(h.claude.specs).toHaveLength(1);
  });

  test("can't retry its Run, so it posts nothing more to ADO", async () => {
    await setUp();
    h.ado.update(1, { state: "Closed" });
    await h.post("/api/backlog/refresh");

    const res = await h.post("/api/work-items/1/retry");

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#1 is out of scope in Azure DevOps, so it can't run again. Clean it Up instead.");
    expect(h.claude.specs).toHaveLength(1);
  });

  test("Backlog Work Items are never marked out of scope", async () => {
    await setUp();
    expect((await h.get("/api/backlog")).body.workItems).toEqual([expect.not.objectContaining({ outOfScope: expect.anything() })]);
  });
});

describe("Cleaning Up an out-of-scope Work Item", () => {
  test("deletes its Work Item Folder, local branch and Runs, and it leaves the board", async () => {
    const { clone, folder } = await setUp();
    h.ado.update(1, { state: "Closed" });
    await h.post("/api/backlog/refresh");

    const res = await cleanUp(1);

    expect(res.status).toBe(200);
    expect(await placed()).toEqual([]);
    expect(existsSync(folder)).toBe(false);
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
    expect(await backlogIds()).toEqual([2]);
    expect((await h.get("/api/work-items/1/runs")).status).toBe(404);
  });

  test("is refused while its Run is in progress", async () => {
    const { buckets } = await setUp();
    await h.put("/api/work-items/1/placement", { bucketId: buckets[1] });
    const run = await h.claude.nextRun();
    h.ado.update(1, { state: "Closed" });
    await h.post("/api/backlog/refresh");

    const res = await cleanUp(1);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#1 has a Run in progress in Implement. Wait for it to end.");
    run.succeed();
    await h.settledRun(1);
  });

  test("is refused while its Run is queued", async () => {
    const { buckets } = await setUp();
    await h.configure(["Web"], { runLimit: 1 });
    // #2 takes the only slot, so #1's Run waits.
    await h.put("/api/work-items/2/placement", { bucketId: buckets[0] });
    const blocker = await h.claude.nextRun();
    await h.put("/api/work-items/1/placement", { bucketId: buckets[1] });
    h.ado.update(1, { state: "Closed" });
    await h.post("/api/backlog/refresh");

    const res = await cleanUp(1);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#1 has a Run waiting in Implement. Wait for it to end.");
    blocker.exit("Claude exited with code 1."); // so #2 stays in Analyze, leaving #1's Run the slot
    (await h.claude.nextRun()).succeed();
    await h.settledRun(1);
  });

  test("deletes its unpushed commits too", async () => {
    const { clone, folder, worktree } = await setUp();
    scratch.commit(worktree, "unpushed work");
    h.ado.update(1, { state: "Closed" });
    await h.post("/api/backlog/refresh");

    const confirmed = (await h.get("/api/work-items/1/clean-up")).body;
    expect((await cleanUp(1, confirmed)).status).toBe(200);

    expect(await placed()).toEqual([]);
    expect(existsSync(folder)).toBe(false);
    expect(scratch.git(clone, "branch", "--list", BRANCH)).toBe("");
    expect(await backlogIds()).toEqual([2]);
  });

  test("of a Work Item not in a Pipeline is refused", async () => {
    await setUp();
    const res = await cleanUp(2);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#2 isn't in a Pipeline.");
  });
});
