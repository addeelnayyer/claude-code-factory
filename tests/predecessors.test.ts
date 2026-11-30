import { afterEach, describe, expect, test } from "bun:test";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch> | undefined;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

const url = (project: string, id: number) => `https://dev.azure.com/contoso/${project}/_workitems/edit/${id}`;

/** Each Backlog Work Item's open Predecessors, by its id. */
async function predecessors() {
  const { workItems } = (await h.get("/api/backlog")).body;
  return Object.fromEntries(workItems.map((w: any) => [w.id, w.predecessors]));
}

describe("Predecessors", () => {
  test("a Backlog Work Item lists its open Predecessors, from any project, assignee or type", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [10, 11, 12, 13] },
      { id: 2, title: "Free-standing", type: "Bug", state: "New", project: "Web" },
      { id: 10, title: "Payments API", type: "Feature", state: "Active", project: "Api", assignedTo: "other@example.com" },
      { id: 11, title: "Card schema", type: "Task", state: "New", project: "Web", assignedTo: "other@example.com" },
      { id: 12, title: "Old spike", type: "Task", state: "Closed", project: "Web" },
      { id: 13, title: "Fixed already", type: "Bug", state: "Resolved", project: "Web", assignedTo: "other@example.com" },
    );
    await h.configure(["Web"]);

    await h.post("/api/backlog/refresh");

    expect(await predecessors()).toEqual({
      1: [
        { id: 10, title: "Payments API", url: url("Api", 10) },
        { id: 11, title: "Card schema", url: url("Web", 11) },
      ],
      2: [],
    });
  });

  test("a Predecessor the user can't read still counts as open, without a title", async () => {
    h = await createHarness();
    h.ado.add({ id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [99] });
    await h.configure(["Web"]);

    await h.post("/api/backlog/refresh");

    expect((await predecessors())[1]).toEqual([{ id: 99, title: null, url: "https://dev.azure.com/contoso/_workitems/edit/99" }]);
  });

  test("Predecessors don't appear on the board just for being Predecessors", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [10] },
      { id: 10, title: "Payments API", type: "Feature", state: "Active", project: "Api" },
    );
    await h.configure(["Web"]);

    await h.post("/api/backlog/refresh");

    expect((await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id)).toEqual([1]);
  });

  test("a State in the Resolved, Completed or Removed category, whatever its name, stops a Predecessor counting", async () => {
    h = await createHarness();
    h.ado.setStates("Api", "Feature", [
      { name: "Proposed", closed: false },
      { name: "Shipped", closed: false, resolved: true },
      { name: "Retired", closed: true },
    ]);
    h.ado.add(
      { id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [10, 11, 12] },
      { id: 10, title: "Proposed one", type: "Feature", state: "Proposed", project: "Api" },
      { id: 11, title: "Shipped one", type: "Feature", state: "Shipped", project: "Api" },
      { id: 12, title: "Retired one", type: "Feature", state: "Retired", project: "Api" },
    );
    await h.configure(["Web"]);

    await h.post("/api/backlog/refresh");

    expect((await predecessors())[1]).toEqual([{ id: 10, title: "Proposed one", url: url("Api", 10) }]);
  });

  test("a Predecessor in one of the Unblocking States for its type stops counting, in any project", async () => {
    h = await createHarness();
    h.ado.setStates("Web", "Task", [
      { name: "New", closed: false },
      { name: "DEV - Completed", closed: false },
      { name: "Closed", closed: true },
    ]);
    h.ado.setStates("Api", "Task", [
      { name: "New", closed: false },
      { name: "DEV - Completed", closed: false },
      { name: "Closed", closed: true },
    ]);
    h.ado.setStates("Web", "Bug", [
      { name: "Active", closed: false },
      { name: "DEV - Completed", closed: false },
      { name: "Closed", closed: true },
    ]);
    h.ado.add(
      { id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [10, 11, 12, 13] },
      { id: 10, title: "Web task", type: "Task", state: "DEV - Completed", project: "Web", assignedTo: "other@example.com" },
      { id: 11, title: "Api task", type: "Task", state: "DEV - Completed", project: "Api", assignedTo: "other@example.com" },
      { id: 12, title: "Same name, other type", type: "Bug", state: "DEV - Completed", project: "Web", assignedTo: "other@example.com" },
      { id: 13, title: "Not started", type: "Task", state: "New", project: "Web", assignedTo: "other@example.com" },
    );
    await h.configure(["Web"], { unblockingStates: { Task: ["DEV - Completed"] } });

    await h.post("/api/backlog/refresh");

    expect((await predecessors())[1]).toEqual([
      { id: 12, title: "Same name, other type", url: url("Web", 12) },
      { id: 13, title: "Not started", url: url("Web", 13) },
    ]);
  });

  test("choosing a Predecessor's State as an Unblocking State clears Blocked on the next refresh, and unchoosing it brings it back", async () => {
    h = await createHarness();
    h.ado.setStates("Web", "Task", [
      { name: "DEV - Completed", closed: false },
      { name: "Closed", closed: true },
    ]);
    h.ado.add(
      { id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [10] },
      { id: 10, title: "Web task", type: "Task", state: "DEV - Completed", project: "Web", assignedTo: "other@example.com" },
    );
    await h.configure(["Web"]);
    await h.post("/api/backlog/refresh");
    expect((await predecessors())[1]).toEqual([{ id: 10, title: "Web task", url: url("Web", 10) }]);

    await h.configure(["Web"], { unblockingStates: { Task: ["DEV - Completed"] } });
    await h.post("/api/backlog/refresh");
    expect((await predecessors())[1]).toEqual([]);

    await h.configure(["Web"], { unblockingStates: {} });
    await h.post("/api/backlog/refresh");
    expect((await predecessors())[1]).toEqual([{ id: 10, title: "Web task", url: url("Web", 10) }]);
  });

  test("closing, resolving or removing the last open Predecessor, or removing its link, clears Blocked on the next refresh", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Closed by", type: "User Story", state: "New", project: "Web", predecessors: [10] },
      { id: 2, title: "Resolved by", type: "User Story", state: "New", project: "Web", predecessors: [11] },
      { id: 3, title: "Removed by", type: "User Story", state: "New", project: "Web", predecessors: [12] },
      { id: 4, title: "Unlinked", type: "User Story", state: "New", project: "Web", predecessors: [13] },
      { id: 10, title: "P10", type: "Task", state: "Active", project: "Web", assignedTo: "other@example.com" },
      { id: 11, title: "P11", type: "Bug", state: "Active", project: "Web", assignedTo: "other@example.com" },
      { id: 12, title: "P12", type: "Task", state: "Active", project: "Web", assignedTo: "other@example.com" },
      { id: 13, title: "P13", type: "Task", state: "Active", project: "Web", assignedTo: "other@example.com" },
    );
    await h.configure(["Web"]);
    await h.post("/api/backlog/refresh");
    expect(Object.values(await predecessors()).map(p => (p as unknown[]).length)).toEqual([1, 1, 1, 1]);

    h.ado.update(10, { state: "Closed" });
    h.ado.update(11, { state: "Resolved" });
    h.ado.update(12, { state: "Removed" });
    h.ado.update(4, { predecessors: [] });
    await h.post("/api/backlog/refresh");

    expect(await predecessors()).toEqual({ 1: [], 2: [], 3: [], 4: [] });
  });

  test("a Predecessor reopened in ADO makes the Work Item Blocked again on the next refresh", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [10] },
      { id: 10, title: "Payments API", type: "Task", state: "Closed", project: "Web" },
    );
    await h.configure(["Web"]);
    await h.post("/api/backlog/refresh");
    expect((await predecessors())[1]).toEqual([]);

    h.ado.update(10, { state: "Active" });
    await h.post("/api/backlog/refresh");

    expect((await predecessors())[1]).toEqual([{ id: 10, title: "Payments API", url: url("Web", 10) }]);
  });

  test("the server still accepts a Blocked Work Item dragged into a Pipeline, which keeps its open Predecessors", async () => {
    h = await createHarness();
    scratch = createScratch();
    h.ado.addRepo("Web", "web-app");
    h.ado.add(
      { id: 1, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [10] },
      { id: 10, title: "Payments API", type: "Task", state: "Active", project: "Web", assignedTo: "other@example.com" },
    );
    await h.configure(["Web"]);
    await h.post("/api/backlog/refresh");
    const localPath = scratch.clone("web", "https://dev.azure.com/contoso/Web/_git/web-app");
    const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
    const pipeline = await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id });
    const bucket = await h.post(`/api/pipelines/${pipeline.body.id}/buckets`, { name: "Doing", state: "Active" });

    const res = await h.put("/api/work-items/1/placement", { bucketId: bucket.body.id });

    expect(res.status).toBe(200);
    const { pipelines } = (await h.get("/api/board")).body;
    expect(pipelines[0].buckets[0].workItems[0]).toMatchObject({ id: 1, predecessors: [{ id: 10, title: "Payments API", url: url("Web", 10) }] });
  });
});
