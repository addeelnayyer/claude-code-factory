// Flows: Inbox and Board, 1. Triage the Inbox.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows, type Flow } from "./support/flow.ts";

const flows = useFlows();

const workItem = async (flow: Flow, id: number) =>
  (await flow.get("/api/board")).body.pipelines.flatMap((p: any) => p.buckets).flatMap((b: any) => b.workItems).find((w: any) => w.id === id);

/**
 * A board with one Work Item in each Inbox group, every Run held by the test:
 * - #1 "Login page", in Features › Analyze, awaiting approval to run `git push`;
 * - #2 "Logout", in Features › Analyze, failed;
 * - #3 "Signup form", in Features › Analyze, finished but kept from moving on to the Status Bucket Closed because ADO refuses State writes;
 * - #4 "Tidy README", finished in Chores › Tidy, the last Bucket of its Pipeline.
 * `finishTidyCi` then has #5 "Tidy CI" finish in Chores › Tidy too, for a second end-of-Pipeline row once the first has
 * gone: two such rows would offer the same Clean Up and Dismiss buttons, which nothing names apart.
 */
async function boardNeedingTheUser() {
  const flow = await flows.start();
  flow.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "User Story", state: "Active", project: "Web" },
    { id: 3, title: "Signup form", type: "User Story", state: "Active", project: "Web" },
    { id: 4, title: "Tidy README", type: "Task", state: "Active", project: "Web" },
    { id: 5, title: "Tidy CI", type: "Task", state: "Active", project: "Web" },
  );
  await flow.configure(["Web"]);
  await flow.post("/api/backlog/refresh");
  const repoBindingId = await flow.repoBinding("Web", "web-app");
  const { id: features } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
  const [analyze] = await flow.addBuckets(features, ["Analyze", "=Closed"]);
  const { id: chores } = (await flow.post("/api/pipelines", { name: "Chores", repoBindingId })).body;
  const [tidy] = await flow.addBuckets(chores, ["Tidy"]);
  flow.claude.hold();
  const enter = async (id: number, bucketId: number) => {
    await flow.put(`/api/work-items/${id}/placement`, { bucketId });
    return flow.claude.nextRun();
  };

  const asking = await enter(1, analyze!);
  const push = asking.ask("Bash", { command: "git push" });
  (await enter(2, analyze!)).exit("Claude crashed.");
  flow.ado.failStateWriteWith("TF401320: Closing needs a reviewer.");
  (await enter(3, analyze!)).succeed();
  (await enter(4, tidy!)).succeed();
  const inGroup = (id: number, group: string) => flow.eventually(async () => (await workItem(flow, id))?.inbox === group, `#${id} in ${group}`);
  for (const [id, group] of Object.entries({ 1: "awaiting_approval", 2: "failed", 3: "ready_to_advance", 4: "end_of_pipeline" })) await inGroup(Number(id), group);
  const finishTidyCi = async () => {
    (await enter(5, tidy!)).succeed();
    await inGroup(5, "end_of_pipeline");
  };
  return { flow, asking, push, finishTidyCi };
}

/** Holds the browser's next request to `path` until the returned function is called, so a test sees the page while it's in flight. */
async function holdNext(flow: Flow, path: RegExp) {
  let release!: () => void;
  const released = new Promise<void>(resolve => (release = resolve));
  await flow.page.route(path, async route => {
    await released;
    await route.continue();
  }, { times: 1 });
  return release;
}

describe("Triage the Inbox", () => {
  test("the Inbox is at #/inbox and behind Inbox in the Nav", async () => {
    const flow = await flows.start();
    await flow.open("#/inbox");
    await expect(flow.page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();

    await flow.page.getByRole("navigation").getByRole("link", { name: "Board" }).click();
    await expect(flow.page.getByRole("heading", { name: "Inbox", level: 1 })).toBeHidden();
    await flow.page.getByRole("navigation").getByRole("link", { name: "Inbox" }).click();

    await expect(flow.page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
    await expect(flow.page.getByText("Nothing needs you.")).toBeVisible();
  });

  test("working through each group empties the Inbox, and the Nav badge goes", async () => {
    const { flow, asking, push, finishTidyCi } = await boardNeedingTheUser();
    await flow.open("#/inbox");
    const page = flow.page;
    const inboxLink = page.getByRole("navigation").getByRole("link", { name: "Inbox" });
    await expect(inboxLink).toHaveAccessibleName("Inbox 4");
    for (const [group, count] of [["Awaiting approval", 1], ["Failed", 1], ["Finished — ready to advance", 1], ["Finished — end of Pipeline", 1]]) {
      await expect(page.getByRole("heading", { name: `${group} ${count}` })).toBeVisible();
    }

    // Awaiting approval: Allow one request, then Deny the next.
    await expect(page.getByText("git push", { exact: true })).toBeVisible();
    await expect(page.getByText("+ Bash(git push)")).toBeVisible();
    await page.getByRole("button", { name: "Allow" }).click();
    expectValue((await push).behavior).toBe("allow");
    await expect(page.getByRole("heading", { name: "Login page" })).toBeHidden();
    const deleting = asking.ask("Bash", { command: "rm -rf build" });
    await expect(page.getByText("rm -rf build", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Deny" }).click();
    expectValue((await deleting).behavior).toBe("deny");
    await expect(page.getByRole("heading", { name: "Login page" })).toBeHidden();

    // Failed: Retry starts another Run in the same Bucket; the row hides while the request is in flight.
    const retrying = await holdNext(flow, /\/api\/work-items\/2\/retry$/);
    await page.getByRole("button", { name: "Retry Analyze" }).click();
    await expect(page.getByRole("heading", { name: "Logout" })).toBeHidden();
    retrying();
    await flow.claude.nextRun();
    await expect(page.getByRole("heading", { name: "Logout" })).toBeHidden();

    // Ready to advance: once ADO accepts State writes again, it moves into Closed.
    flow.ado.failStateWriteWith(null);
    await page.getByRole("button", { name: "Run Closed →" }).click();
    await expect(page.getByRole("heading", { name: "Signup form" })).toBeHidden();
    await flow.eventually(() => flow.ado.item(3).state === "Closed", "#3 Closed in ADO");
    expectValue(await flow.bucketOf(3)).toBe("Closed");

    // End of Pipeline: Clean Up one, confirming, then Dismiss another.
    await page.getByRole("button", { name: "Clean Up", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Clean Up #4?" })).toBeVisible();
    await page.getByRole("button", { name: /Clean Up$/, disabled: false }).click();
    await expect(page.getByRole("heading", { name: "Tidy README" })).toBeHidden();
    await flow.eventually(async () => (await flow.get("/api/backlog")).body.workItems.some((w: any) => w.id === 4), "#4 back in the Backlog");

    await finishTidyCi();
    await expect(page.getByRole("heading", { name: "Tidy CI" })).toBeVisible();
    const dismissing = await holdNext(flow, /\/api\/runs\/\d+\/dismiss$/);
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByRole("heading", { name: "Tidy CI" })).toBeHidden();
    dismissing();
    await flow.eventually(async () => (await workItem(flow, 5))?.run.dismissed === true, "#5 Dismissed");
    expectValue(await flow.bucketOf(5)).toBe("Tidy");

    await expect(page.getByText("Nothing needs you.")).toBeVisible();
    await expect(inboxLink).toHaveAccessibleName("Inbox");
  });

  test("a row whose action fails hides at once, then comes back with the error", async () => {
    const { flow } = await boardNeedingTheUser();
    await flow.open("#/inbox");
    const page = flow.page;

    const moving = await holdNext(flow, /\/api\/work-items\/3\/placement$/);
    await page.getByRole("button", { name: "Run Closed →" }).click();
    await expect(page.getByRole("heading", { name: "Signup form" })).toBeHidden();
    moving();

    await expect(page.getByRole("heading", { name: "Signup form" })).toBeVisible();
    await expect(page.getByText("#3: Azure DevOps didn't set #3 to Closed: TF401320: Closing needs a reviewer.")).toBeVisible();
    expectValue(flow.ado.item(3).state).toBe("Active");
  });
});
