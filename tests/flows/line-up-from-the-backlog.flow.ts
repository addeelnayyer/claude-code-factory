// Flows: Inbox and Board, 4. Line Up from the Backlog.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows, type Flow } from "./support/flow.ts";

const flows = useFlows();

/** An ISO timestamp `hours` hours ago, so the Backlog's order by creation is known and every Work Item passes any cutoff. */
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

/** Three Work Items in Web and one in Mobile, oldest first: Login page, Signup form, Password reset, Push alerts. */
function addWorkItems(flow: Flow) {
  flow.ado.add(
    { id: 101, title: "Login page", type: "User Story", state: "Active", project: "Web", tags: ["ui"], sprint: "Sprint 1", createdAt: hoursAgo(4) },
    { id: 102, title: "Signup form", type: "Bug", state: "New", project: "Web", tags: ["api"], sprint: "Sprint 2", createdAt: hoursAgo(3) },
    { id: 103, title: "Password reset", type: "Task", state: "Active", project: "Web", createdAt: hoursAgo(2) },
    { id: 201, title: "Push alerts", type: "User Story", state: "Active", project: "Mobile", createdAt: hoursAgo(1) },
  );
}

/** A Pipeline in the project with one reviewed Prompt Bucket, answering its id. */
async function pipeline(flow: Flow, repoBindingId: number, name: string, bucket: string) {
  const { id } = (await flow.post("/api/pipelines", { name, repoBindingId })).body;
  await flow.addBuckets(id, [bucket]);
  return id as number;
}

const backlogOf = (flow: Flow) => flow.page.getByRole("region", { name: "Backlog" });
/** The Backlog's Work Item titles, in the order shown. */
const titles = (flow: Flow) => backlogOf(flow).getByRole("heading", { level: 3 });
const card = (flow: Flow, title: string) => backlogOf(flow).getByRole("article").filter({ hasText: title });
const linedUpFor = async (flow: Flow, id: number) =>
  ((await flow.get("/api/backlog")).body.workItems as { id: number; linedUp: { pipeline: string } | null }[]).find(w => w.id === id)?.linedUp?.pipeline ?? null;

describe("Line Up from the Backlog", () => {
  test("each Backlog filter narrows the Work Items, and Order reorders them", async () => {
    const flow = await flows.start();
    addWorkItems(flow);
    await flow.configure(["Web", "Mobile"]);
    await flow.post("/api/backlog/refresh");
    const binding = await flow.repoBinding("Web", "web-app");
    await flow.lineUp([103], await pipeline(flow, binding, "Features", "Analyze"));

    await flow.open("#/backlog");
    const backlog = backlogOf(flow);
    const all = ["Login page", "Signup form", "Password reset", "Push alerts"];
    await expect(titles(flow)).toHaveText(all);
    const clearFilters = async () => {
      await backlog.getByRole("button", { name: "Clear filters" }).click();
      await expect(titles(flow)).toHaveText(all);
    };

    await backlog.getByRole("searchbox").fill("reset");
    await expect(titles(flow)).toHaveText(["Password reset"]);
    await backlog.getByRole("searchbox").fill("#102");
    await expect(titles(flow)).toHaveText(["Signup form"]);
    await clearFilters();

    await backlog.getByRole("button", { name: "Bug", exact: true }).click();
    await expect(titles(flow)).toHaveText(["Signup form"]);
    await backlog.getByRole("button", { name: "Task", exact: true }).click();
    await expect(titles(flow)).toHaveText(["Signup form", "Password reset"]);
    await clearFilters();

    await backlog.getByRole("combobox", { name: "Project" }).selectOption("Mobile");
    await expect(titles(flow)).toHaveText(["Push alerts"]);
    await clearFilters();

    await backlog.getByRole("combobox", { name: "Tag" }).selectOption("ui");
    await expect(titles(flow)).toHaveText(["Login page"]);
    await clearFilters();

    await backlog.getByRole("combobox", { name: "Sprint" }).selectOption("Sprint 2");
    await expect(titles(flow)).toHaveText(["Signup form"]);
    await clearFilters();

    await backlog.getByRole("button", { name: "State", exact: true }).click();
    await flow.page.getByRole("option", { name: "New" }).click();
    await flow.page.keyboard.press("Escape");
    await expect(titles(flow)).toHaveText(["Signup form"]);
    await clearFilters();

    await backlog.getByRole("combobox", { name: "Lined Up" }).selectOption("Features");
    await expect(titles(flow)).toHaveText(["Password reset"]);
    await clearFilters();

    await backlog.getByRole("combobox", { name: "Order" }).selectOption("Newest first");
    await expect(titles(flow)).toHaveText([...all].reverse());
  });

  test("Work Items ticked with a Shift-click range are Lined Up, wait until they can, then enter the first Bucket on their own", async () => {
    const flow = await flows.start();
    addWorkItems(flow);
    // Signup form has the Ready Tag but waits on an open Predecessor assigned to someone else, so not in the Backlog.
    flow.ado.update(102, { tags: ["ready-for-agent"], predecessors: [900] });
    flow.ado.add({ id: 900, title: "Old API", type: "Task", state: "Active", project: "Web", assignedTo: "someone@example.com" });
    await flow.configure(["Web", "Mobile"]);
    await flow.post("/api/backlog/refresh");
    const web = await flow.repoBinding("Web", "web-app");
    await pipeline(flow, web, "Features", "Analyze");
    await pipeline(flow, web, "Bugs", "Fix");
    await pipeline(flow, await flow.repoBinding("Mobile", "mobile-app"), "Mobile app", "Build");

    await flow.open("#/backlog");
    const backlog = backlogOf(flow);
    await backlog.getByRole("checkbox", { name: "Pick #101" }).click();
    await backlog.getByRole("checkbox", { name: "Pick #103" }).click({ modifiers: ["Shift"] });
    await expect(backlog.getByRole("checkbox", { name: "Pick #102" })).toBeChecked();
    await expect(backlog.getByText("3 picked")).toBeVisible();

    // Work Items from two projects can't be Lined Up together.
    await backlog.getByRole("checkbox", { name: "Pick #201" }).click();
    await expect(backlog.getByText("4 picked. Pick Work Items from one project to Line Up.")).toBeVisible();
    await expect(backlog.getByRole("button", { name: "Line Up", exact: true })).toHaveCount(0);
    await backlog.getByRole("checkbox", { name: "Pick #201" }).click();

    // Only the Pipelines working in Web are offered.
    const pipelineSelect = backlog.getByRole("combobox", { name: "Pipeline to Line Up for" });
    await expect(pipelineSelect.getByRole("option")).toHaveText(["Features", "Bugs"]);
    await pipelineSelect.selectOption("Bugs");
    await backlog.getByRole("button", { name: "Line Up", exact: true }).click();

    await expect(card(flow, "Login page").getByText("Lined Up for Bugs")).toBeVisible();
    await expect(card(flow, "Login page").getByText("It doesn't have the ready-for-agent tag yet.")).toBeVisible();
    await expect(card(flow, "Signup form").getByText("It's Blocked by #900 Old API.")).toBeVisible();
    await expect(card(flow, "Signup form").getByText("Blocked", { exact: true })).toBeVisible();
    await expect(card(flow, "Password reset").getByText("Lined Up for Bugs")).toBeVisible();
    await expect(backlog.getByText("3 picked")).toHaveCount(0);
    expectValue(await linedUpFor(flow, 102)).toBe("Bugs");
    expectValue(flow.claude.specs).toHaveLength(0);

    // The Tracker gives Login page the Ready Tag and closes Signup form's Predecessor.
    flow.ado.update(101, { tags: ["ui", "ready-for-agent"] });
    flow.ado.update(900, { state: "Closed" });
    await flow.post("/api/backlog/refresh");

    const bugs = flow.page.getByRole("region", { name: "Bugs" });
    await expect(bugs.getByText("Login page")).toBeVisible();
    await expect(bugs.getByText("Signup form")).toBeVisible();
    await expect(titles(flow)).toHaveText(["Password reset", "Push alerts"]);
    await expect(card(flow, "Password reset").getByText("Lined Up for Bugs")).toBeVisible();
    expectValue(await flow.bucketOf(101)).toBe("Fix");
    expectValue(await flow.bucketOf(102)).toBe("Fix");
    // Entering the Prompt Bucket started a Run for each.
    await flow.eventually(() => flow.claude.specs.length === 2, "a Run for each Work Item that entered");
    expectValue(flow.claude.specs.map(s => s.prompt).every(p => p.startsWith("Fix "))).toBe(true);
  });

  test("Clear stops Lining Up the picked Work Items", async () => {
    const flow = await flows.start();
    addWorkItems(flow);
    await flow.configure(["Web", "Mobile"]);
    await flow.post("/api/backlog/refresh");
    await flow.lineUp([101, 102], await pipeline(flow, await flow.repoBinding("Web", "web-app"), "Features", "Analyze"));

    await flow.open("#/backlog");
    const backlog = backlogOf(flow);
    await expect(card(flow, "Login page").getByText("Lined Up for Features")).toBeVisible();
    await backlog.getByRole("checkbox", { name: "Pick #101" }).click();
    await backlog.getByRole("button", { name: "Clear", exact: true }).click();

    await expect(card(flow, "Login page").getByText("Lined Up for Features")).toHaveCount(0);
    await expect(card(flow, "Signup form").getByText("Lined Up for Features")).toBeVisible();
    expectValue(await linedUpFor(flow, 101)).toBeNull();
    expectValue(await linedUpFor(flow, 102)).toBe("Features");
  });
});
