import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";
import type { FakeRun } from "./support/fake-claude.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/**
 * A Pipeline Analyze → Implement on a real clone whose main has README.md, with Work Item #1 in Analyze and its Run
 * held active. Claude is held, so every Run waits for the test.
 */
async function setUpActiveRun() {
  h = await createHarness();
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
  scratch.git(clone, "config", `url.${scratch.bare("remote.git")}.insteadOf`, "https://dev.azure.com/contoso/Web/_git/web-app"); // never the network
  scratch.git(clone, "config", "user.name", "Test");
  scratch.git(clone, "config", "user.email", "test@example.com");
  writeFileSync(join(clone, "README.md"), "# Web\n");
  scratch.git(clone, "add", "README.md");
  scratch.git(clone, "commit", "--quiet", "-m", "readme");
  const worktreeRoot = join(scratch.root, "worktrees");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath: clone, baseBranch: "main", worktreeRoot });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const buckets: number[] = [];
  for (const name of ["Analyze", "Implement"]) {
    buckets.push((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name, prompt: `${name} {workItem}.` })).body.id);
    await h.review(buckets.at(-1)!);
  }
  h.claude.hold();
  const { runId } = (await move(buckets[0]!)).body;
  const fake = await h.claude.nextRun();
  return { worktree: join(worktreeRoot, "ado-1", "repo"), buckets: buckets as [number, number], runId: runId as number, fake };
}

const move = (bucketId: number) => h.put("/api/work-items/1/placement", { bucketId });
const stop = () => h.post("/api/work-items/1/stop");
const latestRun = async () => (await h.get("/api/board")).body.pipelines[0].buckets.flatMap((b: any) => b.workItems)[0].run;

/** Stops the Run; Claude edits README.md and adds notes.md while it stops, then exits. */
async function stopLeavingChanges(fake: FakeRun, worktree: string) {
  await stop();
  await fake.stopRequested;
  writeFileSync(join(worktree, "README.md"), "# Web\nHalf done.\n");
  writeFileSync(join(worktree, "notes.md"), "Draft notes\n");
  fake.exit("Claude exited with code 130.");
  return h.settledRun(1);
}

describe("Stop", () => {
  test("asks Claude to stop, but the Run stays active, blocking moves, until Claude has exited", async () => {
    const { buckets, runId, fake } = await setUpActiveRun();

    const stopped = await stop();
    expect(stopped).toEqual({ status: 202, body: { runId } });
    await fake.stopRequested;
    expect((await h.get(`/api/runs/${runId}`)).body.status).toBe("running");
    expect((await move(buckets[1])).body.error).toBe("#1 has a Run in progress in Analyze. Wait for it to end.");

    fake.exit("Claude exited with code 130.");
    expect(await h.settledRun(1)).toMatchObject({ id: runId, status: "stopped", summary: "Stopped." });
  });

  test("that reaches Claude after it has finished leaves the Run finished", async () => {
    const { fake } = await setUpActiveRun();
    await stop();
    await fake.stopRequested;
    fake.succeed({ sessionId: "s-1" });
    expect(await h.settledRun(1)).toMatchObject({ status: "finished", sessionId: "s-1" });
  });

  test("works while the Run awaits approval, and the unanswered request is denied", async () => {
    const { runId, fake } = await setUpActiveRun();
    const decision = fake.ask("Bash", { command: "git push" });
    while ((await latestRun()).status !== "awaiting_approval") await Bun.sleep(5);

    expect(await stop()).toEqual({ status: 202, body: { runId } });
    await fake.stopRequested;
    fake.exit("Claude exited with code 130.");
    expect(await h.settledRun(1)).toMatchObject({ status: "stopped" });
    expect((await decision).behavior).toBe("deny");
    expect(await latestRun()).toMatchObject({ status: "stopped", approvals: [] });
  });

  test("with a clean worktree, unlocks the Work Item: it can move on or Retry", async () => {
    const { fake } = await setUpActiveRun();
    await stop();
    await fake.stopRequested;
    fake.exit();
    await h.settledRun(1);

    expect(await latestRun()).toMatchObject({ status: "stopped", dirty: false });
    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);
    (await h.claude.nextRun()).succeed();
    // The retried Run finished, so the Work Item moves on into Implement, whose Run starts.
    expect((await h.claude.nextRun()).spec.prompt).toStartWith("Implement");
  });

  test("is refused when the Work Item has no active Run", async () => {
    const { fake } = await setUpActiveRun();
    fake.exit("Claude exited with code 1."); // a failed Run stays put, so no Run follows it
    await h.settledRun(1);

    expect(await stop()).toEqual({ status: 409, body: { error: "#1 has no Run in progress." } });
    expect((await h.post("/api/work-items/999/stop")).status).toBe(404);
  });
});

describe("A Run stopped with uncommitted changes", () => {
  test("locks the Work Item: no moves, no Retry and no change to its Bucket's Prompt", async () => {
    const { worktree, buckets, fake } = await setUpActiveRun();
    const run = await stopLeavingChanges(fake, worktree);
    expect(run).toMatchObject({ status: "stopped", summary: "Stopped, leaving uncommitted changes. Discard them or commit them as WIP." });
    expect(await latestRun()).toMatchObject({ status: "stopped", dirty: true });

    const locked = "#1 has uncommitted changes from its stopped Run in Analyze. Discard them or commit them as WIP first.";
    expect(await move(buckets[1])).toEqual({ status: 409, body: { error: locked } });
    expect(await h.post("/api/work-items/1/retry")).toEqual({ status: 409, body: { error: locked } });
    expect(await h.put(`/api/buckets/${buckets[0]}`, { name: "Analyze", prompt: "Something else {workItem}." })).toEqual({
      status: 409,
      body: {
        error: "#1 has uncommitted changes from its stopped Run in Analyze, so its Prompt can't change. Discard them or commit them as WIP first.",
      },
    });
    expect((await h.put(`/api/buckets/${buckets[0]}`, { name: "Analysis", prompt: "Analyze {workItem}." })).status).toBe(200);
  });

  test("can still be cleaned up, deleting the changes", async () => {
    const { worktree, fake } = await setUpActiveRun();
    await stopLeavingChanges(fake, worktree);

    const confirmed = (await h.get("/api/work-items/1/clean-up")).body;
    expect((await h.post("/api/work-items/1/clean-up", confirmed)).status).toBe(200);

    expect(existsSync(worktree)).toBe(false);
    expect((await h.get("/api/board")).body.pipelines[0].buckets.flatMap((b: any) => b.workItems)).toEqual([]);
  });

  test("shows its changes as git status and a diff, including new files", async () => {
    const { worktree, fake } = await setUpActiveRun();
    await stopLeavingChanges(fake, worktree);

    const { status, body } = await h.get("/api/work-items/1/changes");
    expect(status).toBe(200);
    expect(body.files).toEqual([
      { status: "M", path: "README.md" },
      { status: "??", path: "notes.md" },
    ]);
    expect(body.diff).toContain("+Half done.");
    expect(body.diff).toContain("+++ b/notes.md");
    expect(body.diff).toContain("+Draft notes");
  });

  test("Discard resets and cleans the worktree, and unlocks the Work Item", async () => {
    const { worktree, buckets, fake } = await setUpActiveRun();
    const head = scratch.git(worktree, "rev-parse", "HEAD");
    await stopLeavingChanges(fake, worktree);

    expect((await h.post("/api/work-items/1/changes/discard")).status).toBe(200);

    expect(scratch.git(worktree, "status", "--porcelain")).toBe("");
    expect(existsSync(join(worktree, "notes.md"))).toBe(false);
    expect(scratch.git(worktree, "rev-parse", "HEAD")).toBe(head);
    expect(await latestRun()).toMatchObject({ status: "stopped", dirty: false });
    expect((await move(buckets[1])).status).toBe(200);
  });

  test("Commit as WIP commits everything on the Work Item's branch, and unlocks it", async () => {
    const { worktree, buckets, fake } = await setUpActiveRun();
    const head = scratch.git(worktree, "rev-parse", "HEAD");
    await stopLeavingChanges(fake, worktree);

    expect((await h.post("/api/work-items/1/changes/commit")).status).toBe(200);

    expect(scratch.git(worktree, "status", "--porcelain")).toBe("");
    expect(scratch.git(worktree, "rev-parse", "HEAD~1")).toBe(head);
    expect(scratch.git(worktree, "log", "-1", "--format=%s")).toBe("WIP: #1 Login page (stopped in Analyze)");
    expect(scratch.git(worktree, "show", "--name-only", "--format=", "HEAD").split("\n")).toEqual(["README.md", "notes.md"]);
    expect(scratch.git(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("ado/1-login-page");
    expect(await latestRun()).toMatchObject({ dirty: false });
    expect((await move(buckets[1])).status).toBe(200);
  });

  test("Discard and Commit as WIP are refused when no stopped Run left changes", async () => {
    const { fake } = await setUpActiveRun();
    fake.exit("Claude exited with code 1."); // a failed Run stays put, so no Run follows it
    await h.settledRun(1);

    const none = { status: 409, body: { error: "#1 has no uncommitted changes from a stopped Run." } };
    expect(await h.post("/api/work-items/1/changes/discard")).toEqual(none);
    expect(await h.post("/api/work-items/1/changes/commit")).toEqual(none);
    expect((await h.get("/api/work-items/999/changes")).status).toBe(404);
  });
});
