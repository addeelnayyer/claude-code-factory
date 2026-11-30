import { afterEach, describe, expect, test } from "bun:test";
import type { FakeWorkItem } from "./support/fake-ado.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch> | undefined;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

describe("Backlog", () => {
  test("lists the Work Items assigned to me that aren't closed, from the configured projects", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 101, title: "Login page", type: "User Story", state: "Active", project: "Web", tags: ["auth", "ui"], sprint: "Sprint 12" },
      { id: 102, title: "Crash on save", type: "Bug", state: "New", project: "Api" },
      { id: 103, title: "Old story", type: "User Story", state: "Closed", project: "Web" },
      { id: 104, title: "Someone else's", type: "Task", state: "Active", project: "Web", assignedTo: "other@example.com" },
      { id: 105, title: "Other project", type: "Task", state: "Active", project: "Mobile" },
    );
    await h.configure(["Web", "Api"]);

    await h.post("/api/backlog/refresh");
    const res = await h.get("/api/backlog");

    expect(res.status).toBe(200);
    expect(res.body.workItems).toEqual([
      {
        id: 101, tracker: "ado", number: 101, title: "Login page", type: "User Story", state: "Active", tags: ["auth", "ui"],
        project: "Web", sprint: "Sprint 12", url: "https://dev.azure.com/contoso/Web/_workitems/edit/101", predecessors: [], linedUp: null, arrival: false,
      },
      {
        id: 102, tracker: "ado", number: 102, title: "Crash on save", type: "Bug", state: "New", tags: [],
        project: "Api", sprint: null, url: "https://dev.azure.com/contoso/Api/_workitems/edit/102", predecessors: [], linedUp: null, arrival: false,
      },
    ]);
  });

  test("refreshing reloads from ADO: new assignments appear and closed Work Items drop out", async () => {
    h = await createHarness();
    h.ado.add({ id: 1, title: "A", type: "Task", state: "Active", project: "Web" });
    await h.configure(["Web"]);
    await h.post("/api/backlog/refresh");

    h.ado.add({ id: 2, title: "B", type: "Bug", state: "New", project: "Web" });
    h.ado.update(1, { state: "Closed" });
    await h.post("/api/backlog/refresh");

    expect((await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id)).toEqual([2]);
  });

  test("only shows Work Items from the projects configured now, even before the next refresh", async () => {
    h = await createHarness();
    h.ado.add(
      { id: 1, title: "A", type: "Task", state: "Active", project: "Web" },
      { id: 2, title: "B", type: "Task", state: "Active", project: "Api" },
    );
    await h.configure(["Web", "Api"]);
    await h.post("/api/backlog/refresh");

    await h.configure(["Web"]);
    const res = await h.get("/api/backlog");

    expect(res.body.workItems.map((w: { id: number }) => w.id)).toEqual([1]);
    expect(res.body.facets.projects).toEqual(["Web"]);
  });

  test("refreshing tells connected clients the Backlog changed", async () => {
    h = await createHarness();
    await h.configure(["Web"]);
    const events = await h.events();

    await h.post("/api/backlog/refresh");

    expect((await events.next("backlog.refreshed")).event).toBe("backlog.refreshed");
    events.close();
  });

  test("refreshing before an organization is configured is refused with a reason", async () => {
    h = await createHarness();
    const res = await h.post("/api/backlog/refresh");
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("organization");
    expect(h.ado.calls).toEqual([]);
  });

  test("when ADO fails, refresh reports ADO's message and keeps the last Backlog", async () => {
    h = await createHarness();
    h.ado.add({ id: 1, title: "A", type: "Task", state: "Active", project: "Web" });
    await h.configure(["Web"]);
    await h.post("/api/backlog/refresh");

    h.ado.failWith("TF400813: not authorized");
    const res = await h.post("/api/backlog/refresh");

    expect(res.status).toBe(502);
    expect(res.body.error).toContain("TF400813");
    expect((await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id)).toEqual([1]);
  });

  describe("filtering", () => {
    const backlog = async (query: string) => (await h.get(`/api/backlog${query}`)).body;
    const ids = async (query: string) => (await backlog(query)).workItems.map((w: { id: number }) => w.id);
    const states = async (query: string) => (await backlog(query)).facets.states;

    /** Seeds four Work Items across Web and Api; `changes` overrides fields of a Work Item by ID. */
    async function seed(changes: Record<number, Partial<FakeWorkItem>> = {}) {
      h = await createHarness();
      const items: FakeWorkItem[] = [
        { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web", tags: ["auth"], sprint: "Sprint 1" },
        { id: 2, title: "Token expiry", type: "Bug", state: "New", project: "Web", tags: ["auth", "urgent"], sprint: "Sprint 2" },
        { id: 3, title: "Rate limits", type: "Bug", state: "Active", project: "Api", tags: ["urgent"], sprint: "Sprint 1" },
        { id: 4, title: "Docs", type: "Task", state: "New", project: "Api" },
      ];
      h.ado.add(...items.map(i => ({ ...i, ...changes[i.id] })));
      await h.configure(["Web", "Api"]);
      await h.post("/api/backlog/refresh");
    }

    test("by project, type, tag and sprint", async () => {
      await seed();
      expect(await ids("?project=Api")).toEqual([3, 4]);
      expect(await ids("?types=Bug")).toEqual([2, 3]);
      expect(await ids("?tag=auth")).toEqual([1, 2]);
      expect(await ids("?sprint=Sprint%201")).toEqual([1, 3]);
    });

    test("filters combine", async () => {
      await seed();
      expect(await ids("?types=Bug&tag=urgent&project=Web")).toEqual([2]);
      expect(await ids("?types=Task&sprint=Sprint%201")).toEqual([]);
      expect(await ids("?tag=urgent&tag=auth")).toEqual([2, 3]); // a repeated single-choice filter takes its first value
    });

    test("search matches title or ID", async () => {
      await seed();
      expect(await ids("?q=token")).toEqual([2]);
      expect(await ids("?q=3")).toEqual([3]);
      expect(await ids("?q=%233")).toEqual([3]);
    });

    test("with no project picked, the response lists every project, type, tag, sprint and State to filter by, whatever the other filters", async () => {
      await seed();
      expect((await h.get("/api/backlog?types=Task&tag=urgent&sprint=Sprint%201&state=New&q=docs")).body.facets).toEqual({
        projects: ["Api", "Web"],
        types: ["Bug", "Task", "User Story"],
        tags: ["auth", "urgent"],
        sprints: ["Sprint 1", "Sprint 2"],
        states: ["Active", "New"],
        linedUp: [],
      });
    });

    test("by State: several States match any of them, and none applies no State filter", async () => {
      await seed();
      expect(await ids("?state=New")).toEqual([2, 4]);
      expect(await ids("?state=New&state=Active")).toEqual([1, 2, 3, 4]);
      expect(await ids("")).toEqual([1, 2, 3, 4]);
    });

    test("by type: several types match any of them, and none applies no type filter", async () => {
      await seed();
      expect(await ids("?types=Bug")).toEqual([2, 3]);
      expect(await ids("?types=Bug&types=Task")).toEqual([2, 3, 4]);
      expect((await backlog("?types=Bug&types=Task")).filter).toEqual({ types: ["Bug", "Task"] });
      expect(await ids("")).toEqual([1, 2, 3, 4]);
      expect(await ids("?types=")).toEqual([1, 2, 3, 4]);
    });

    test("the State filter combines with the other filters and search", async () => {
      await seed();
      expect(await ids("?state=Active&types=Bug")).toEqual([3]);
      expect(await ids("?state=New&state=Active&project=Web&tag=auth")).toEqual([1, 2]);
      expect(await ids("?state=New&sprint=Sprint%202&q=token")).toEqual([2]);
    });

    test("each State is offered once, whatever projects and types use it", async () => {
      h = await createHarness();
      h.ado.add(
        { id: 1, title: "A", type: "Bug", state: "Dev In Progress", project: "Web" },
        { id: 2, title: "B", type: "User Story", state: "Dev In Progress", project: "Api" },
        { id: 3, title: "C", type: "Task", state: "Active", project: "Api" },
      );
      await h.configure(["Web", "Api"]);
      await h.post("/api/backlog/refresh");

      expect((await h.get("/api/backlog?state=Active")).body.facets.states).toEqual(["Active", "Dev In Progress"]);
    });

    test("after a refresh, a picked State no Backlog Work Item is in any more is no longer offered and is dropped", async () => {
      await seed();
      h.ado.update(2, { state: "Closed" });
      h.ado.update(4, { state: "Active" });
      await h.post("/api/backlog/refresh");

      const res = await h.get("/api/backlog?state=New&state=Active");
      expect(res.body.facets.states).toEqual(["Active"]);
      expect(res.body.filter).toEqual({ state: ["Active"] });

      const gone = await h.get("/api/backlog?state=New");
      expect(gone.body.filter).toEqual({});
      expect(gone.body.workItems.map((w: { id: number }) => w.id)).toEqual([1, 3, 4]);
    });

    test("picking a project narrows the type, tag and sprint options to that project, but still lists every project, and a picked State narrows none of them", async () => {
      await seed();
      expect((await h.get("/api/backlog?project=Api&types=Task&state=New")).body.facets).toEqual({
        projects: ["Api", "Web"],
        types: ["Bug", "Task"],
        tags: ["urgent"],
        sprints: ["Sprint 1"],
        states: ["Active", "New"],
        linedUp: [],
      });
    });

    test("a picked type, tag or sprint the project doesn't offer is dropped, and the response says which filter applied", async () => {
      await seed();
      const res = await h.get("/api/backlog?project=Api&types=User%20Story&tag=auth&sprint=Sprint%201&q=rate");
      expect(res.body.workItems.map((w: { id: number }) => w.id)).toEqual([3]);
      expect(res.body.filter).toEqual({ project: "Api", sprint: "Sprint 1", q: "rate" });
    });

    test("a chosen type the project doesn't offer is dropped, the other chosen types stay, and with none left no type filter applies", async () => {
      await seed();

      expect((await backlog("?project=Api&types=User%20Story&types=Task")).filter).toEqual({ project: "Api", types: ["Task"] });
      expect(await ids("?project=Api&types=User%20Story&types=Task")).toEqual([4]);

      expect((await backlog("?project=Api&types=User%20Story")).filter).toEqual({ project: "Api" });
      expect(await ids("?project=Api&types=User%20Story")).toEqual([3, 4]);
    });

    test("after a refresh, a chosen type no Backlog Work Item is any more is dropped, and the other chosen types stay", async () => {
      await seed();
      h.ado.update(4, { type: "Bug" });
      await h.post("/api/backlog/refresh");

      const res = await backlog("?types=Task&types=User%20Story");
      expect(res.facets.types).toEqual(["Bug", "User Story"]);
      expect(res.filter).toEqual({ types: ["User Story"] });
      expect(res.workItems.map((w: { id: number }) => w.id)).toEqual([1]);
    });

    // In seed() both projects hold Active and New; making #1 Resolved gives Web a State of its own.
    const webResolved = { 1: { state: "Resolved" } };

    test("picking a project narrows the State options to that project's Work Items, and no other filter narrows them", async () => {
      await seed(webResolved);
      expect(await states("")).toEqual(["Active", "New", "Resolved"]);
      expect(await states("?project=Web")).toEqual(["New", "Resolved"]);
      expect(await states("?project=Api")).toEqual(["Active", "New"]);
      expect(await states("?project=Web&types=Bug&tag=urgent&sprint=Sprint%202&q=token")).toEqual(["New", "Resolved"]);
    });

    test("a picked State the project doesn't offer is dropped, and with none left no State filter applies", async () => {
      await seed(webResolved);

      expect((await backlog("?project=Api&state=Resolved&state=Active")).filter).toEqual({ project: "Api", state: ["Active"] });
      expect(await ids("?project=Api&state=Resolved&state=Active")).toEqual([3]);

      expect((await backlog("?project=Api&state=Resolved")).filter).toEqual({ project: "Api" });
      expect(await ids("?project=Api&state=Resolved")).toEqual([3, 4]);
    });

    const unfiltered = async () => (await backlog("")).facets;

    /** Binds `project` to a real clone and places the Work Items in a Status Bucket of a Pipeline on it. */
    async function placeInPipeline(project: string, workItemIds: number[]) {
      scratch = createScratch();
      h.ado.addRepo(project, "repo");
      const localPath = scratch.clone(`repo-${crypto.randomUUID()}`, `https://dev.azure.com/contoso/${project}/_git/repo`);
      const binding = await h.post("/api/repo-bindings", { project, repo: "repo", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
      const pipeline = (await h.post("/api/pipelines", { name: "Work", repoBindingId: binding.body.id })).body;
      const bucket = (await h.post(`/api/pipelines/${pipeline.id}/buckets`, { name: "Doing", state: "Active" })).body;
      for (const id of workItemIds) expect((await h.put(`/api/work-items/${id}/placement`, { bucketId: bucket.id })).status).toBe(200);
    }

    test("a picked project no longer configured is dropped, and the Backlog is as if no project was picked", async () => {
      await seed();
      await h.configure(["Web"]);

      const res = await backlog("?project=Api&types=Bug&tag=auth");
      expect(res.filter).toEqual({ types: ["Bug"], tag: "auth" });
      expect(res.workItems.map((w: { id: number }) => w.id)).toEqual([2]);
      expect(res.facets).toEqual(await unfiltered());
    });

    test("a picked project with no Work Items left in the Backlog is dropped, and the Backlog is as if no project was picked", async () => {
      await seed();
      await placeInPipeline("Api", [3, 4]);

      const res = await backlog("?project=Api&state=New");
      expect(res.facets.projects).toEqual(["Web"]);
      expect(res.filter).toEqual({ state: ["New"] });
      expect(res.workItems.map((w: { id: number }) => w.id)).toEqual([2]);
      expect(res.facets).toEqual(await unfiltered());
    });
  });
});
