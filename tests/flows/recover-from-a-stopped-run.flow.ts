// Flows: Inbox and Board, 7. Recover from a stopped Run.
import { expect as expectValue, describe, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, useFlows, type Flow } from "./support/flow.ts";

const flows = useFlows();

/**
 * Work Item #1 in Analyze, the first of Analyze → Implement on a real clone, whose Run Claude left uncommitted changes
 * in as it stopped: an edit to the tracked commit-1.txt and a new notes.md. Claude stays held, so later Runs wait for the test.
 */
async function stoppedDirtyRun() {
  const flow = await flows.start();
  flow.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await flow.configure(["Web"]);
  await flow.post("/api/backlog/refresh");
  const repoBindingId = await flow.repoBinding("Web", "web-app");
  const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
  const [analyze] = await flow.addBuckets(pipelineId, ["Analyze", "Implement"]);
  flow.claude.hold();
  await flow.put("/api/work-items/1/placement", { bucketId: analyze });
  const run = await flow.claude.nextRun();

  const worktree = join(flow.scratch().root, "worktrees", "ado-1", "repo");
  const git = (...args: string[]) => flow.scratch().git(worktree, ...args);
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const head = git("rev-parse", "HEAD");

  await flow.post("/api/work-items/1/stop");
  await run.stopRequested;
  writeFileSync(join(worktree, "commit-1.txt"), "init\nHalf done.\n");
  writeFileSync(join(worktree, "notes.md"), "Draft notes\n");
  run.exit("Claude exited with code 130.");
  await flow.settledRun(1);

  await flow.open("#/work-item/1");
  return { flow, worktree, git, head };
}

const drawer = (flow: Flow) => flow.page.getByRole("dialog", { name: "Login page" });
const changes = (flow: Flow) => drawer(flow).getByRole("region", { name: "Uncommitted changes" });

describe("Recover from a stopped Run", () => {
  test("the drawer shows a dirty Run's Uncommitted Changes and diff, which lock it; Discard removes them and Retry starts a new Run in the same Bucket", async () => {
    const { flow, worktree, git, head } = await stoppedDirtyRun();

    // 1. Uncommitted Changes appear on the dirty Run, listing its files with their diff.
    await expect(changes(flow).getByRole("listitem").filter({ hasText: "commit-1.txt" })).toBeVisible();
    await expect(changes(flow).getByRole("listitem").filter({ hasText: "notes.md" })).toBeVisible();
    await expect(changes(flow).getByText("+Half done.")).toBeVisible();
    await expect(changes(flow).getByText("+Draft notes")).toBeVisible();
    // Locked until they're dealt with: no Retry, and moving on is refused with the reason.
    await expect(drawer(flow).getByRole("button", { name: "Move to Implement →" })).toBeDisabled();
    await expect(drawer(flow).getByText("#1 has uncommitted changes from its stopped Run in Analyze. Discard them or commit them as WIP first.")).toBeVisible();
    await expect(drawer(flow).getByRole("button", { name: "Retry Analyze" })).toHaveCount(0);

    // 2. Discard, after a confirm.
    const asked = flow.answerConfirm();
    await changes(flow).getByRole("button", { name: "Discard" }).click();
    expectValue(await asked).toBe("Discard every uncommitted change in the worktree? This can't be undone.");
    await expect(changes(flow)).toHaveCount(0);
    expectValue(git("status", "--porcelain")).toBe("");
    expectValue(existsSync(join(worktree, "notes.md"))).toBe(false);
    expectValue(readFileSync(join(worktree, "commit-1.txt"), "utf8")).toBe("init");
    expectValue(git("rev-parse", "HEAD")).toBe(head);

    // 3. Retry the Bucket: a new Run of Analyze's Prompt starts.
    await drawer(flow).getByRole("button", { name: "Retry Analyze" }).click();
    const retried = await flow.claude.nextRun();
    expectValue(retried.spec.prompt).toStartWith("Analyze");
    expectValue((await flow.get("/api/work-items/1/runs")).body.runs.map((r: any) => r.bucketName)).toEqual(["Analyze", "Analyze"]);
    expectValue(await flow.bucketOf(1)).toBe("Analyze");
    await expect(drawer(flow).getByRole("button", { name: "■ Stop" })).toBeVisible();
  });

  test("Commit as WIP commits the changes on the Work Item's branch, and the Work Item can move on", async () => {
    const { flow, git, head } = await stoppedDirtyRun();
    await expect(changes(flow).getByText("+Half done.")).toBeVisible();

    // 2. Commit as WIP.
    await changes(flow).getByRole("button", { name: "Commit as WIP" }).click();
    await expect(changes(flow)).toHaveCount(0);
    expectValue(git("status", "--porcelain")).toBe("");
    expectValue(git("rev-parse", "HEAD~1")).toBe(head);
    expectValue(git("log", "-1", "--format=%s")).toBe("WIP: #1 Login page (stopped in Analyze)");
    expectValue(git("show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["commit-1.txt", "notes.md"]);

    // 3. Move the Work Item on: it reaches Implement, whose Run starts.
    await drawer(flow).getByRole("button", { name: "Move to Implement →" }).click();
    await flow.arrivesIn(1, "Implement");
    expectValue((await flow.claude.nextRun()).spec.prompt).toStartWith("Implement");
  });
});
