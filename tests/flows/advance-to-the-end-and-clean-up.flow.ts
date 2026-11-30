// Flows: Inbox and Board, 8. Advance to the end and clean up.
import { expect as expectValue, describe, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, useFlows, type Flow } from "./support/flow.ts";

const flows = useFlows();

const boardItem = async (flow: Flow, id: number) =>
  (await flow.get("/api/board")).body.pipelines.flatMap((p: any) => p.buckets).flatMap((b: any) => b.workItems).find((w: any) => w.id === id);
const inBacklog = async (flow: Flow, id: number) => (await flow.get("/api/backlog")).body.workItems.some((w: any) => w.id === id);

/**
 * A Pipeline "Features" of three Prompt Buckets, Analyze › Build › Ship, the last two not yet reviewed, so a Work Item
 * whose Run finishes stays put until the test reviews the next one and the user moves it on. Every Run is held by the
 * test. The Repo Binding's clone is pointed at a local bare repo, so Clean Up's losses preview never reaches the network.
 */
async function pipeline(...items: { id: number; title: string }[]) {
  const flow = await flows.start();
  flow.ado.add(...items.map(i => ({ ...i, type: "User Story", state: "Active", project: "Web" })));
  await flow.configure(["Web"]);
  await flow.post("/api/backlog/refresh");
  const repoBindingId = await flow.repoBinding("Web", "web-app");
  const clone = (await flow.get("/api/repo-bindings")).body.find((b: any) => b.id === repoBindingId).localPath as string;
  const scratch = flow.scratch();
  const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
  const [analyze, build, ship] = (await flow.addBuckets(pipelineId, ["Analyze", "?Build", "?Ship"])) as [number, number, number];
  flow.claude.hold();
  const inGroup = (id: number, group: string) => flow.eventually(async () => (await boardItem(flow, id))?.inbox === group, `#${id} in ${group}`);

  /** Has the Work Item's Runs finish in Analyze, then Build, then Ship, with no user needed. */
  async function runToTheEnd(id: number) {
    await flow.review(build);
    await flow.review(ship);
    await flow.put(`/api/work-items/${id}/placement`, { bucketId: analyze });
    for (const bucket of ["Build", "Ship"]) {
      (await flow.claude.nextRun()).succeed();
      await flow.arrivesIn(id, bucket);
    }
    (await flow.claude.nextRun()).succeed();
    await inGroup(id, "end_of_pipeline");
  }

  return { flow, clone, scratch, buckets: { analyze, build, ship }, inGroup, runToTheEnd };
}

describe("Advance to the end and clean up", () => {
  test("a finished Run moves on from the drawer and from the Inbox, then Clean Up names the losses and sends it back to the Backlog", async () => {
    const { flow, clone, scratch, buckets, inGroup } = await pipeline({ id: 1, title: "Login page" });
    const page = flow.page;
    await flow.put("/api/work-items/1/placement", { bucketId: buckets.analyze });
    (await flow.claude.nextRun()).succeed();
    await inGroup(1, "ready_to_advance");

    // From the drawer: "Move to Build →" once Build takes Work Items.
    await flow.review(buckets.build);
    await flow.open("#/work-item/1");
    const drawer = page.getByRole("dialog", { name: "Login page" });
    await drawer.getByRole("button", { name: "Move to Build →" }).click();
    const building = await flow.claude.nextRun();
    await expect(drawer.getByRole("tabpanel", { name: "Build · running" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Move to Ship →" })).toBeVisible();
    expectValue(await flow.bucketOf(1)).toBe("Build");

    // While the Build Run works, it leaves an unpushed commit and an uncommitted file in the Work Item's worktree: the
    // clone's only one besides its own, which git lists first (by its real path, so not comparable to `clone` on macOS).
    const [, worktree] = scratch
      .git(clone, "worktree", "list", "--porcelain")
      .split("\n")
      .filter(line => line.startsWith("worktree "))
      .map(line => line.slice("worktree ".length));
    if (!worktree) throw new Error("the Work Item has no worktree");
    scratch.commit(worktree, "Add the login form");
    writeFileSync(join(worktree, "notes.txt"), "half done");
    building.succeed();
    await inGroup(1, "ready_to_advance");

    // From the Inbox: "Run Ship →".
    await flow.review(buckets.ship);
    await drawer.getByRole("button", { name: "Close" }).click();
    await page.getByRole("navigation").getByRole("link", { name: "Inbox" }).click();
    await expect(page.getByRole("heading", { name: "Finished — ready to advance 1" })).toBeVisible();
    await page.getByRole("button", { name: "Run Ship →" }).click();
    (await flow.claude.nextRun()).succeed();

    // The last Bucket: under "Finished — end of Pipeline".
    await expect(page.getByRole("heading", { name: "Finished — end of Pipeline 1" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Login page" })).toBeVisible();
    await expect(page.getByText("Features › Ship")).toBeVisible();
    expectValue(await flow.bucketOf(1)).toBe("Ship");

    // Clean Up lists the losses before confirming.
    await page.getByRole("button", { name: "Clean Up", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Clean Up #1?" })).toBeVisible();
    await expect(page.getByText("This work exists nowhere else and will be lost:")).toBeVisible();
    await expect(page.getByText("1 unpushed commit", { exact: true })).toBeVisible();
    await expect(page.getByText("• Add the login form")).toBeVisible();
    await expect(page.getByText("1 uncommitted file", { exact: true })).toBeVisible();
    await expect(page.getByText("• notes.txt")).toBeVisible();
    await expect(page.getByText("it goes back to the Backlog.", { exact: false })).toBeVisible();
    expectValue(await flow.bucketOf(1)).toBe("Ship");

    await page.getByRole("button", { name: "Delete it all and Clean Up" }).click();
    await expect(page.getByRole("heading", { name: "Login page" })).toBeHidden();
    await expect(page.getByText("Nothing needs you.")).toBeVisible();
    await flow.eventually(() => inBacklog(flow, 1), "#1 back in the Backlog");
    expectValue(await flow.bucketOf(1)).toBeUndefined();

    await page.getByRole("navigation").getByRole("link", { name: "Board" }).click();
    await expect(page.getByRole("region", { name: "Backlog" }).getByText("Login page")).toBeVisible();
  });

  test("Clean Up of a Work Item out of scope in the Tracker takes it off the board", async () => {
    const { flow, runToTheEnd } = await pipeline({ id: 2, title: "Logout" });
    const page = flow.page;
    await runToTheEnd(2);
    flow.ado.update(2, { state: "Closed" });
    await flow.post("/api/backlog/refresh");
    await flow.eventually(async () => (await boardItem(flow, 2))?.outOfScope === true, "#2 out of scope");

    await flow.open("#/inbox");
    await expect(page.getByRole("heading", { name: "Finished — end of Pipeline 1" })).toBeVisible();
    await page.getByRole("button", { name: "Clean Up", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Clean Up #2?" })).toBeVisible();
    await expect(page.getByText("it leaves the board.", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: /Clean Up$/, disabled: false }).click();

    await expect(page.getByRole("heading", { name: "Logout" })).toBeHidden();
    await flow.eventually(async () => (await flow.bucketOf(2)) === undefined, "#2 out of its Pipeline");
    expectValue(await inBacklog(flow, 2)).toBe(false);
    await page.getByRole("navigation").getByRole("link", { name: "Board" }).click();
    await expect(page.getByRole("region", { name: "Backlog" })).toBeVisible();
    await expect(page.getByText("Logout")).toBeHidden();
  });

  test("Dismiss keeps the Work Item in the last Bucket, with no Inbox entry", async () => {
    const { flow, runToTheEnd } = await pipeline({ id: 3, title: "Signup form" });
    const page = flow.page;
    await runToTheEnd(3);

    await flow.open("#/inbox");
    await expect(page.getByRole("heading", { name: "Finished — end of Pipeline 1" })).toBeVisible();
    await page.getByRole("button", { name: "Dismiss" }).click();

    await expect(page.getByRole("heading", { name: "Signup form" })).toBeHidden();
    await expect(page.getByText("Nothing needs you.")).toBeVisible();
    await flow.eventually(async () => (await boardItem(flow, 3))?.run.dismissed === true, "#3 Dismissed");
    expectValue((await boardItem(flow, 3)).inbox).toBeNull();
    expectValue(await flow.bucketOf(3)).toBe("Ship");
    await expect(page.getByRole("navigation").getByRole("link", { name: "Inbox" })).toHaveAccessibleName("Inbox");
  });
});
