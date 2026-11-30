import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { join } from "node:path";
import type { RollingDays } from "../src/server/settings.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

// Ahead of UTC, so a Work Item created early on a local day was created the day before in UTC: checking UTC days fails.
const zone = process.env.TZ;
beforeAll(() => void (process.env.TZ = "Asia/Dubai"));
afterAll(() => void (zone === undefined ? delete process.env.TZ : (process.env.TZ = zone)));

let h: Harness;
let scratch: ReturnType<typeof createScratch> | undefined;
afterEach(async () => {
  setSystemTime();
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

/** The moment, as an ISO timestamp, that's `hours`:`minutes` on the given day in this machine's time zone. */
const local = (year: number, month: number, day: number, hours = 12, minutes = 0) => new Date(year, month - 1, day, hours, minutes).toISOString();
const customCutoff = (date: string) => ({ creationCutoff: { kind: "custom" as const, date } });
const lastDays = (days: RollingDays) => ({ creationCutoff: { kind: "last" as const, days } });
const backlogIds = async (query = "") => (await h.get(`/api/backlog${query}`)).body.workItems.map((w: { id: number }) => w.id);
const placed = async () => (await h.get("/api/board")).body.pipelines[0].buckets.flatMap((b: { workItems: unknown[] }) => b.workItems);

/**
 * ADO project Web with repo web-app bound to a real clone, `items` cached by a refresh with no cutoff, and a Pipeline
 * Features whose Buckets are built from `buckets` as `h.addBuckets` does. Returns the Pipeline's ID and its Buckets' IDs.
 */
async function setUp(items: Parameters<Harness["ado"]["add"]>, buckets: string[]) {
  h = await createHarness();
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(...items);
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath: clone, baseBranch: "main", worktreeRoot: join(scratch.root, "worktrees") });
  const { id } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  return { id: id as number, buckets: await h.addBuckets(id, buckets) };
}

describe("A Custom Creation Cutoff", () => {
  test("hides Backlog Work Items created before its day, in this machine's time zone, and shows the day itself and later", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Long ago", type: "Task", state: "Active", project: "Web", createdAt: local(2025, 6, 1) },
      { id: 2, title: "Late the day before", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 2, 28, 23, 59) },
      { id: 3, title: "Early on the day", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 3, 1, 0, 1) },
      { id: 4, title: "Later", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 9, 15) },
    );
    await h.configure(["Web"], customCutoff("2026-03-01"));

    await h.post("/api/backlog/refresh");

    expect(await backlogIds()).toEqual([3, 4]);
  });

  test("applies to GitHub Work Items as it does to ADO ones", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Old story", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 1, 10) },
      { id: 2, title: "New story", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 3, 1) },
    );
    h.github.add(
      { repo: "octo/web", number: 12, title: "Old issue", createdAt: local(2026, 2, 28, 23, 59) },
      { repo: "octo/web", number: 13, title: "New issue", createdAt: local(2026, 4, 2) },
    );
    await h.configure(["Web"], { repositories: ["octo/web"], ...customCutoff("2026-03-01") });

    await h.post("/api/backlog/refresh");

    const shown = (await h.get("/api/backlog")).body.workItems.map((w: { tracker: string; number: number }) => `${w.tracker} #${w.number}`).sort();
    expect(shown).toEqual(["ado #2", "github #13"]);
  });

  test("offers only the filter values of Work Items that show, drops a value only hidden ones had, and searches only those that show", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Old login bug", type: "Bug", state: "New", project: "Api", tags: ["legacy"], sprint: "Sprint 1", createdAt: local(2025, 1, 1) },
      { id: 2, title: "New login page", type: "User Story", state: "Active", project: "Web", tags: ["auth"], sprint: "Sprint 9", createdAt: local(2026, 5, 1) },
    );
    await h.configure(["Web", "Api"]);
    await h.post("/api/backlog/refresh");

    await h.configure(["Web", "Api"], customCutoff("2026-03-01"));

    const all = (await h.get("/api/backlog")).body;
    expect(all.facets).toEqual({ projects: ["Web"], types: ["User Story"], tags: ["auth"], sprints: ["Sprint 9"], states: ["Active"], linedUp: [] });
    const filtered = (await h.get("/api/backlog?type=Bug&tag=legacy&sprint=Sprint%201&state=New&project=Api")).body;
    expect(filtered.filter).toEqual({});
    expect(filtered.workItems.map((w: { id: number }) => w.id)).toEqual([2]);
    expect(await backlogIds("?q=login")).toEqual([2]);
  });

  test("takes effect as soon as Settings are saved, and widening or clearing it brings hidden Work Items back, without a refresh", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "2025", type: "Task", state: "Active", project: "Web", createdAt: local(2025, 6, 1) },
      { id: 2, title: "February", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 2, 10) },
      { id: 3, title: "May", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 5, 1) },
    );
    await h.configure(["Web"]);
    await h.post("/api/backlog/refresh");
    const refreshes = () => h.ado.calls.filter(c => c.method === "listMyActiveWorkItems").length;
    const before = refreshes();

    await h.configure(["Web"], customCutoff("2026-03-01"));
    expect(await backlogIds()).toEqual([3]);

    await h.configure(["Web"], customCutoff("2026-01-01"));
    expect(await backlogIds()).toEqual([2, 3]);

    await h.configure(["Web"], { creationCutoff: { kind: "all" } });
    expect(await backlogIds()).toEqual([1, 2, 3]);
    expect(refreshes()).toBe(before);
  });

  test("shows Children and Predecessors whatever their age, and an old Predecessor still Blocks", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Old groundwork", type: "Task", state: "Active", project: "Web", createdAt: local(2025, 1, 1) },
      { id: 2, title: "Checkout", type: "User Story", state: "New", project: "Web", predecessors: [1], createdAt: local(2026, 5, 1) },
      { id: 3, title: "Old child", type: "Task", state: "Closed", project: "Web", parent: 2, createdAt: local(2025, 1, 1) },
      { id: 4, title: "Old open child", type: "Task", state: "Active", project: "Web", parent: 2, assignedTo: "other@example.com", createdAt: local(2025, 1, 1) },
    );
    await h.configure(["Web"], customCutoff("2026-03-01"));
    await h.post("/api/backlog/refresh");

    const { workItems } = (await h.get("/api/backlog")).body;
    expect(workItems).toEqual([expect.objectContaining({ id: 2, predecessors: [{ id: 1, title: "Old groundwork", url: "https://dev.azure.com/contoso/Web/_workitems/edit/1" }] })]);
    const children = (await h.get("/api/work-items/2/children")).body;
    expect(children.children.map((c: { id: number }) => c.id)).toEqual([3, 4]);
    expect(children.summary).toEqual({ total: 2, closed: 1 });
  });

  test("never touches a Work Item in a Pipeline, however old: it stays, isn't out of scope, and can move and run again", async () => {
    const { buckets } = await setUp([{ id: 1, title: "Old story", type: "User Story", state: "Active", project: "Web", createdAt: local(2025, 1, 1) }], ["Analyze", "Implement"]);
    h.claude.hold();
    await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });
    (await h.claude.nextRun()).exit("Claude exited with code 1."); // a failed Run leaves it in Analyze
    await h.settledRun(1);

    await h.configure(["Web"], customCutoff("2026-03-01"));
    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id: 1, outOfScope: false })]);
    expect((await h.put("/api/work-items/1/placement", { bucketId: buckets[1] })).status).toBe(200);
    (await h.claude.nextRun()).succeed();
    expect(await h.bucketOf(1)).toBe("Implement");
    expect(await placed()).toEqual([expect.objectContaining({ id: 1, outOfScope: false })]);
    expect((await h.get(`/api/work-items/1/runs`)).body.runs).toHaveLength(2);
  });
});

describe("A rolling Creation Cutoff", () => {
  // Today is 26 Oct 2026; the cutoff day is that many days before it.
  test.each([
    [7, [2026, 10, 19]],
    [30, [2026, 9, 26]],
    [90, [2026, 7, 28]],
  ] as const)("of the last %i days shows Work Items created on the day that many days before today, and hides earlier ones", async (days, [year, month, day]) => {
    setSystemTime(new Date(2026, 9, 26, 0, 30)); // just after midnight, this machine's time
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "Late the day before", type: "Task", state: "Active", project: "Web", createdAt: local(year, month, day - 1, 23, 59) },
      { id: 2, title: "Early on the day", type: "Task", state: "Active", project: "Web", createdAt: local(year, month, day, 0, 1) },
      { id: 3, title: "Today", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 10, 26, 0, 10) },
    );
    await h.configure(["Web"], lastDays(days));

    await h.post("/api/backlog/refresh");

    expect(await backlogIds()).toEqual([2, 3]);
  });

  test("moves on with today, so Work Items that age past it leave the Backlog without any change to Settings, while a Custom cutoff stays put", async () => {
    setSystemTime(new Date(2026, 9, 26, 9, 0));
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "19 Oct", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 10, 19, 18, 0) },
      { id: 2, title: "20 Oct", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 10, 20, 8, 0) },
      { id: 3, title: "25 Oct", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 10, 25) },
    );
    await h.configure(["Web"], lastDays(7));
    await h.post("/api/backlog/refresh");
    expect(await backlogIds()).toEqual([1, 2, 3]);

    setSystemTime(new Date(2026, 9, 27, 0, 5)); // just past midnight
    await h.post("/api/backlog/refresh");
    expect(await backlogIds()).toEqual([2, 3]);

    setSystemTime(new Date(2026, 9, 28, 9, 0));
    expect(await backlogIds()).toEqual([3]);

    await h.configure(["Web"], customCutoff("2026-10-19"));
    setSystemTime(new Date(2026, 11, 31, 9, 0));
    await h.post("/api/backlog/refresh");
    expect(await backlogIds()).toEqual([1, 2, 3]);
  });

  test("never touches a Work Item in a Pipeline that ages past it: it stays and isn't out of scope", async () => {
    setSystemTime(new Date(2026, 9, 26, 9, 0));
    const { buckets } = await setUp([{ id: 1, title: "Story", type: "User Story", state: "Active", project: "Web", createdAt: local(2026, 10, 20) }], ["Analyze"]);
    h.claude.hold();
    await h.put("/api/work-items/1/placement", { bucketId: buckets[0] });
    (await h.claude.nextRun()).exit("Claude exited with code 1."); // a failed Run leaves it in Analyze
    await h.settledRun(1);
    await h.configure(["Web"], lastDays(7));

    setSystemTime(new Date(2026, 10, 30, 9, 0));
    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id: 1, outOfScope: false })]);
  });

  test("keeps a Lined Up Work Item that ages past it in the Backlog", async () => {
    setSystemTime(new Date(2026, 9, 26, 9, 0));
    const features = await setUp(
      [
        { id: 1, title: "Lined Up", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 10, 20) },
        { id: 2, title: "Not Lined Up", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 10, 20) },
      ],
      ["=Active"],
    );
    await h.lineUp([1], features.id);
    await h.configure(["Web"], lastDays(7));

    setSystemTime(new Date(2026, 10, 30, 9, 0));
    await h.post("/api/backlog/refresh");

    expect(await backlogIds()).toEqual([1]);
  });
});

describe("The Backlog", () => {
  test("reports the Creation Cutoff that applied, with its earliest day, and nothing for All time", async () => {
    setSystemTime(new Date(2026, 9, 26, 0, 30)); // just after midnight, this machine's time
    h = await createHarness();
    await h.configure(["Web"]);
    expect((await h.get("/api/backlog")).body.creationCutoff).toBeNull();

    await h.configure(["Web"], lastDays(30));
    expect((await h.get("/api/backlog")).body.creationCutoff).toEqual({ kind: "last", days: 30, earliest: "2026-09-26" });

    await h.configure(["Web"], customCutoff("2026-03-01"));
    expect((await h.get("/api/backlog")).body.creationCutoff).toEqual({ kind: "custom", date: "2026-03-01", earliest: "2026-03-01" });

    await h.configure(["Web"], { creationCutoff: { kind: "all" } });
    expect((await h.get("/api/backlog")).body.creationCutoff).toBeNull();
  });
});

describe("A Lined Up Work Item", () => {
  const oldStory = () => ({ id: 1, title: "Old story", type: "User Story", state: "New", project: "Web", createdAt: local(2025, 1, 1) });
  const newTask = () => ({ id: 2, title: "New task", type: "Task", state: "Active", project: "Web", createdAt: local(2026, 5, 1) });
  const oldBug = () => ({ id: 3, title: "Old bug", type: "Bug", state: "New", project: "Web", createdAt: local(2025, 2, 1) });

  test("is listed in the Backlog however old, showing the Pipeline it's Lined Up for", async () => {
    const features = await setUp([oldStory(), newTask()], ["=Active"]);
    await h.lineUp([1], features.id);

    await h.configure(["Web"], customCutoff("2026-03-01"));

    const { workItems } = (await h.get("/api/backlog")).body;
    expect(workItems.map((w: { id: number }) => w.id)).toEqual([1, 2]);
    expect(workItems[0].linedUp).toMatchObject({ pipelineId: features.id, pipeline: "Features" });
  });

  test("enters its Pipeline on its own once it has the Ready Tag and isn't Blocked, alongside a newer one", async () => {
    const blocker = { id: 10, title: "Payments API", type: "Feature", state: "Active", project: "Web", assignedTo: "other@example.com" };
    const features = await setUp([{ ...oldStory(), predecessors: [10] }, newTask(), blocker], ["=Active"]);
    await h.lineUp([1, 2], features.id);
    await h.configure(["Web"], customCutoff("2026-03-01"));

    h.ado.update(1, { tags: ["ready-for-agent"] });
    h.ado.update(2, { tags: ["ready-for-agent"] });
    await h.post("/api/backlog/refresh");
    expect(await h.bucketOf(2)).toBe("Active");
    expect(await backlogIds()).toEqual([1]);

    h.ado.update(10, { state: "Resolved" });
    await h.post("/api/backlog/refresh");
    expect(await h.bucketOf(1)).toBe("Active");
    expect(await backlogIds()).toEqual([]);
  });

  test("is hidden once its Pipeline is cleared or deleted", async () => {
    const features = await setUp([oldStory(), newTask(), oldBug()], ["=Active"]);
    await h.lineUp([1, 3], features.id);
    await h.configure(["Web"], customCutoff("2026-03-01"));
    expect(await backlogIds()).toEqual([1, 3, 2]); // oldest first

    await h.lineUp([1], null);
    expect(await backlogIds()).toEqual([3, 2]);

    expect((await h.del(`/api/pipelines/${features.id}`)).status).toBe(204);
    expect(await backlogIds()).toEqual([2]);
  });

  test("isn't Lined Up once Cleaned Up, so the cutoff hides it until it's widened or cleared", async () => {
    const features = await setUp([oldStory(), newTask()], ["=Active"]);
    await h.lineUp([1], features.id);
    await h.configure(["Web"], customCutoff("2026-03-01"));
    expect((await h.put("/api/work-items/1/placement", { bucketId: features.buckets[0] })).status).toBe(200);
    expect(await h.bucketOf(1)).toBe("Active");

    expect((await h.post("/api/work-items/1/clean-up")).status).toBe(200);
    expect(await h.bucketOf(1)).toBeUndefined();
    expect(await backlogIds()).toEqual([2]);

    await h.configure(["Web"], customCutoff("2025-01-01"));
    expect(await backlogIds()).toEqual([1, 2]);
    await h.configure(["Web"], { creationCutoff: { kind: "all" } });
    expect((await h.get("/api/backlog")).body.workItems).toEqual([expect.objectContaining({ id: 1, linedUp: null }), expect.objectContaining({ id: 2 })]);
  });

  test("is offered by the Lined Up choice and the other facets, however old", async () => {
    const features = await setUp([oldStory(), newTask()], ["=Active"]);
    await h.lineUp([1], features.id);
    await h.configure(["Web"], customCutoff("2026-03-01"));

    const { facets } = (await h.get("/api/backlog")).body;
    expect(facets).toMatchObject({ types: ["Task", "User Story"], states: ["Active", "New"], linedUp: ["Features"] });
    expect(await backlogIds("?linedUp=Features")).toEqual([1]);
    expect(await backlogIds("?types=User%20Story")).toEqual([1]);
  });
});
