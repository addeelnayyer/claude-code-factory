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

const USER_STORY_STATES = [
  { name: "New", closed: false },
  { name: "Active", closed: false },
  { name: "Resolved", closed: false },
  { name: "Closed", closed: true },
  { name: "Removed", closed: true },
];

/** ADO project Web with a Feature (#10) and a User Story (#20) in the Backlog, and the User Story's allowed States. */
async function setUp() {
  h = await createHarness();
  h.ado.add(
    { id: 10, title: "Checkout", type: "Feature", state: "Active", project: "Web" },
    { id: 20, title: "Pay by card", type: "User Story", state: "New", project: "Web" },
  );
  h.ado.setStates("Web", "User Story", USER_STORY_STATES);
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
}

/** Puts Work Item #20 into the first Bucket of a Pipeline on a bound repo. */
async function placeInPipeline() {
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  const localPath = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
  const pipeline = await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id });
  const bucket = await h.post(`/api/pipelines/${pipeline.body.id}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}." });
  await h.review(bucket.body.id);
  expect((await h.put("/api/work-items/20/placement", { bucketId: bucket.body.id })).status).toBe(200);
  await h.settledRun(20);
}

const backlog = async () => (await h.get("/api/backlog")).body;
const setState = (id: number, state: string) => h.put(`/api/work-items/${id}/state`, { state });

describe("A Work Item's Children", () => {
  test("are its direct Children, whoever they're assigned to and whatever their State, in backlog order", async () => {
    await setUp();
    h.ado.add(
      { id: 31, title: "Card form", type: "User Story", state: "Active", project: "Web", parent: 10, order: 2, assignedTo: "other@example.com" },
      { id: 32, title: "Receipt", type: "User Story", state: "Closed", project: "Web", parent: 10, order: 1 },
      { id: 33, title: "Refunds", type: "User Story", state: "New", project: "Web", parent: 10 },
      { id: 34, title: "Apple Pay", type: "User Story", state: "New", project: "Web", parent: 10 },
      { id: 41, title: "Grandchild", type: "Task", state: "Active", project: "Web", parent: 31 },
    );

    const res = await h.get("/api/work-items/10/children");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      children: [
        { id: 32, title: "Receipt", type: "User Story", state: "Closed", closed: true, url: "https://dev.azure.com/contoso/Web/_workitems/edit/32" },
        { id: 31, title: "Card form", type: "User Story", state: "Active", closed: false, url: "https://dev.azure.com/contoso/Web/_workitems/edit/31" },
        { id: 33, title: "Refunds", type: "User Story", state: "New", closed: false, url: "https://dev.azure.com/contoso/Web/_workitems/edit/33" },
        { id: 34, title: "Apple Pay", type: "User Story", state: "New", closed: false, url: "https://dev.azure.com/contoso/Web/_workitems/edit/34" },
      ],
      summary: { total: 4, closed: 1 },
    });
  });

  test("are empty when the Work Item has none", async () => {
    await setUp();
    expect((await h.get("/api/work-items/20/children")).body).toEqual({ children: [], summary: { total: 0, closed: 0 } });
  });

  test("are fetched fresh from ADO each time", async () => {
    await setUp();
    h.ado.add({ id: 31, title: "Card form", type: "User Story", state: "Active", project: "Web", parent: 10 });
    await h.get("/api/work-items/10/children");

    h.ado.update(31, { state: "Closed" });

    expect((await h.get("/api/work-items/10/children")).body.summary).toEqual({ total: 1, closed: 1 });
  });

  test("are listed for a Work Item in a Pipeline too", async () => {
    await setUp();
    h.ado.add({ id: 51, title: "Validate card", type: "Task", state: "Active", project: "Web", parent: 20 });
    await placeInPipeline();

    const res = await h.get("/api/work-items/20/children");

    expect(res.status).toBe(200);
    expect(res.body.children.map((c: { id: number }) => c.id)).toEqual([51]);
  });

  test("are refused for a Work Item the board doesn't know", async () => {
    await setUp();
    const res = await h.get("/api/work-items/999/children");
    expect(res.status).toBe(404);
    expect(res.body.error).toContain("#999");
  });

  test("surface ADO's failure as an error", async () => {
    await setUp();
    h.ado.failWith("Azure DevOps is down.");

    const res = await h.get("/api/work-items/10/children");

    expect(res.status).toBe(502);
    expect(res.body.error).toBe("Azure DevOps is down.");
  });
});

describe("A Work Item's allowed States", () => {
  test("are the States its type allows in its project, each marked closed or not", async () => {
    await setUp();
    h.ado.setStates("Web", "Feature", [{ name: "New", closed: false }, { name: "Done", closed: true }]);
    h.ado.setStates("Api", "User Story", [{ name: "Proposed", closed: false }]);

    expect((await h.get("/api/work-items/20/states")).body).toEqual({ states: USER_STORY_STATES });
    expect((await h.get("/api/work-items/10/states")).body).toEqual({ states: [{ name: "New", closed: false }, { name: "Done", closed: true }] });
  });

  test("are refused for a Work Item the board doesn't know", async () => {
    await setUp();
    expect((await h.get("/api/work-items/999/states")).status).toBe(404);
  });
});

describe("Changing a Backlog Work Item's State", () => {
  test("writes it to ADO and shows it in the Backlog", async () => {
    await setUp();

    const res = await setState(20, "Active");

    expect(res.status).toBe(200);
    expect(h.ado.stateWrites).toEqual([{ id: 20, state: "Active" }]);
    const b = await backlog();
    expect(b.workItems.find((w: { id: number }) => w.id === 20).state).toBe("Active");
    expect(b.facets.states).toEqual(["Active"]);
  });

  test("to a closed State removes the Work Item from the Backlog", async () => {
    await setUp();

    const res = await setState(20, "Closed");

    expect(res.status).toBe(200);
    expect(res.body.leftBacklog).toBe(true);
    expect(h.ado.stateWrites).toEqual([{ id: 20, state: "Closed" }]);
    expect((await backlog()).workItems.map((w: { id: number }) => w.id)).toEqual([10]);
  });

  test("to a State the type doesn't allow is refused without writing to ADO", async () => {
    await setUp();

    const res = await setState(20, "Dev In Progress");

    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Dev In Progress");
    expect(h.ado.stateWrites).toEqual([]);
  });

  test("without a State is refused", async () => {
    await setUp();
    expect((await h.put("/api/work-items/20/state", {})).status).toBe(400);
    expect((await h.put("/api/work-items/20/state", null)).status).toBe(400);
    expect(h.ado.stateWrites).toEqual([]);
  });

  test("returns ADO's message when ADO refuses, and leaves the State unchanged", async () => {
    await setUp();
    h.ado.failStateWriteWith("The field 'Reason' is required.");

    const res = await setState(20, "Resolved");

    expect(res.status).toBe(502);
    expect(res.body.error).toBe("The field 'Reason' is required.");
    expect((await backlog()).workItems.find((w: { id: number }) => w.id === 20).state).toBe("New");
  });

  test("is refused for a Work Item in a Pipeline, whose State changes go through Status Buckets", async () => {
    await setUp();
    await placeInPipeline();

    const res = await setState(20, "Active");

    expect(res.status).toBe(409);
    expect(res.body.error).toContain("Status Bucket");
    expect(h.ado.stateWrites).toEqual([]);
  });

  test("is refused for a Work Item the board doesn't know", async () => {
    await setUp();
    expect((await setState(999, "Active")).status).toBe(404);
    expect(h.ado.stateWrites).toEqual([]);
  });

  test("tells connected clients the board changed", async () => {
    await setUp();
    const events = await h.events();

    await setState(20, "Active");

    expect((await events.next("board.changed")).event).toBe("board.changed");
    events.close();
  });
});
