import { afterEach, describe, expect, test } from "bun:test";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

type Listed = { id: number; tracker: string; number: number; project: string; title: string };

const backlog = async () => (await h.get("/api/backlog")).body.workItems as Listed[];
/** Each Backlog Work Item as its Tracker, project and number, sorted. */
const keys = async () => (await backlog()).map(w => `${w.tracker} ${w.project} #${w.number}`).sort();

/** GitHub only: the repositories, and no ADO organization. */
const configureGitHub = (repositories: string[], options: { pollInterval?: number } = {}) =>
  h.configure([], { organization: "", repositories, ...options });

describe("GitHub issues in the Backlog", () => {
  test("lists the open issues assigned to me from the configured repositories, never pull requests", async () => {
    h = await createHarness();
    h.github.add(
      { repo: "octo/web", number: 12, title: "Login page", labels: ["auth", "ui"], milestone: "v1.2", issueType: "Feature" },
      { repo: "octo/web", number: 13, title: "Crash on save" },
      { repo: "octo/web", number: 14, title: "Fix login", pullRequest: true },
      { repo: "octo/web", number: 15, title: "Old issue", state: "closed" },
      { repo: "octo/web", number: 16, title: "Someone else's", assignees: ["hubot"] },
      { repo: "octo/web", number: 17, title: "Shared", assignees: ["hubot", "octocat"] },
      { repo: "octo/mobile", number: 18, title: "Not configured" },
    );
    expect((await configureGitHub(["octo/web"])).status).toBe(200);

    const refreshed = await h.post("/api/backlog/refresh");

    expect(refreshed.status).toBe(200);
    expect(refreshed.body.count).toBe(3);
    const items = await backlog();
    expect(items.map(({ id, ...w }) => w)).toEqual([
      {
        tracker: "github", number: 12, title: "Login page", type: "Feature", state: "Open", tags: ["auth", "ui"], project: "octo/web",
        sprint: "v1.2", url: "https://github.com/octo/web/issues/12", predecessors: [], linedUp: null, arrival: false,
      },
      {
        tracker: "github", number: 13, title: "Crash on save", type: "Issue", state: "Open", tags: [], project: "octo/web",
        sprint: null, url: "https://github.com/octo/web/issues/13", predecessors: [], linedUp: null, arrival: false,
      },
      {
        tracker: "github", number: 17, title: "Shared", type: "Issue", state: "Open", tags: [], project: "octo/web",
        sprint: null, url: "https://github.com/octo/web/issues/17", predecessors: [], linedUp: null, arrival: false,
      },
    ] as any);
    expect(h.ado.calls).toEqual([]); // ADO is off without an organization
  });

  test("ADO and GitHub Work Items share one Backlog, and the same number in two repositories is two Work Items", async () => {
    h = await createHarness();
    h.ado.add({ id: 7, title: "ADO seven", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 7, title: "Web seven" }, { repo: "octo/api", number: 7, title: "Api seven" });
    await h.configure(["Web"], { repositories: ["octo/web", "octo/api"] });

    expect((await h.post("/api/backlog/refresh")).body.count).toBe(3);

    const items = await backlog();
    expect(await keys()).toEqual(["ado Web #7", "github octo/api #7", "github octo/web #7"]);
    expect(items.find(w => w.tracker === "ado")!.id).toBe(7); // ADO Work Items keep their number as their id
    expect(new Set(items.map(w => w.id)).size).toBe(3);
    // Each one opens on its own.
    for (const w of items) expect((await h.get(`/api/work-items/${w.id}/runs`)).status).toBe(200);
  });

  test("refreshing reloads from GitHub: new assignments appear and closed issues drop out", async () => {
    h = await createHarness();
    h.github.add({ repo: "octo/web", number: 1, title: "A" });
    await configureGitHub(["octo/web"]);
    await h.post("/api/backlog/refresh");

    h.github.add({ repo: "octo/web", number: 2, title: "B" });
    h.github.update("octo/web", 1, { state: "closed" });
    h.github.update("octo/web", 2, { title: "B, renamed" });
    await h.post("/api/backlog/refresh");
    expect(await keys()).toEqual(["github octo/web #2"]);

    h.github.update("octo/web", 1, { state: "open" });
    await h.post("/api/backlog/refresh");
    expect(await keys()).toEqual(["github octo/web #1", "github octo/web #2"]);
    expect((await backlog()).find(w => w.number === 2)!.title).toBe("B, renamed");
  });

  test("only shows Work Items from the repositories configured now, even before the next refresh", async () => {
    h = await createHarness();
    h.github.add({ repo: "octo/web", number: 1, title: "A" }, { repo: "octo/api", number: 2, title: "B" });
    await configureGitHub(["octo/web", "octo/api"]);
    await h.post("/api/backlog/refresh");

    await configureGitHub(["OCTO/WEB"]);

    expect(await keys()).toEqual(["github octo/web #1"]);
  });

  test("dropping every repository leaves the ADO Work Items alone", async () => {
    h = await createHarness();
    h.ado.add({ id: 1, title: "A", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 2, title: "B" });
    await h.configure(["Web"], { repositories: ["octo/web"] });
    await h.post("/api/backlog/refresh");

    await h.configure(["Web"]);

    expect(await keys()).toEqual(["ado Web #1"]);
  });

  test("turning ADO off drops its Work Items but keeps GitHub's", async () => {
    h = await createHarness();
    h.ado.add({ id: 1, title: "A", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 2, title: "B" });
    await h.configure(["Web"], { repositories: ["octo/web"] });
    await h.post("/api/backlog/refresh");

    await configureGitHub(["octo/web"]);
    await h.post("/api/backlog/refresh");

    expect(await keys()).toEqual(["github octo/web #2"]);
  });
});

describe("Each Tracker refreshes on its own", () => {
  async function mixedBoard(options: { pollInterval?: number } = {}) {
    h.ado.add({ id: 1, title: "ADO one", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 2, title: "GitHub two" });
    await h.configure(["Web"], { repositories: ["octo/web"], ...options });
    await h.post("/api/backlog/refresh");
    // What each Tracker holds changes, so a refresh that reaches it shows.
    h.ado.add({ id: 3, title: "ADO three", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 4, title: "GitHub four" });
  }

  test("Refresh that can't reach ADO still refreshes GitHub, leaves ADO's Work Items as they were, and says what failed", async () => {
    h = await createHarness();
    await mixedBoard();
    h.ado.failWith("TF400813: not authorized", "rejected");

    const res = await h.post("/api/backlog/refresh");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 2, failures: [{ tracker: "ado", error: "TF400813: not authorized" }] });
    expect(await keys()).toEqual(["ado Web #1", "github octo/web #2", "github octo/web #4"]);
  });

  test("Refresh that can't reach GitHub still refreshes ADO", async () => {
    h = await createHarness();
    await mixedBoard();
    h.github.failWith("GitHub is unavailable (HTTP 503).", "unreachable");

    const res = await h.post("/api/backlog/refresh");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ count: 2, failures: [{ tracker: "github", error: "GitHub is unavailable (HTTP 503)." }] });
    expect(await keys()).toEqual(["ado Web #1", "ado Web #3", "github octo/web #2"]);
  });

  test("Refresh that reaches neither Tracker fails and changes nothing", async () => {
    h = await createHarness();
    await mixedBoard();
    h.ado.failWith("TF400813: not authorized", "rejected");
    h.github.failWith("Not signed in to GitHub.", "signed-out");

    const res = await h.post("/api/backlog/refresh");

    expect(res.status).toBe(502);
    expect(res.body.error).toContain("TF400813");
    expect(await keys()).toEqual(["ado Web #1", "github octo/web #2"]);
  });

  test("a Poll Interval check that can't reach ADO still refreshes GitHub", async () => {
    h = await createHarness({ minuteMs: 10 });
    await mixedBoard({ pollInterval: 100 });
    h.ado.failWith("TF400813: not authorized", "rejected");
    await h.configure(["Web"], { repositories: ["octo/web"], pollInterval: 1 });

    await pollUntil(1000, "GitHub's new issue didn't appear", async () =>
      (await keys()).includes("github octo/web #4") ? { value: true } : null,
    );
    expect(await keys()).toEqual(["ado Web #1", "github octo/web #2", "github octo/web #4"]);
  });

  test("a Poll Interval check that can't reach GitHub still refreshes ADO", async () => {
    h = await createHarness({ minuteMs: 10 });
    await mixedBoard({ pollInterval: 100 });
    h.github.failWith("Not signed in to GitHub.", "signed-out");
    await h.configure(["Web"], { repositories: ["octo/web"], pollInterval: 1 });

    await pollUntil(1000, "ADO's new Work Item didn't appear", async () => ((await keys()).includes("ado Web #3") ? { value: true } : null));
    expect(await keys()).toEqual(["ado Web #1", "ado Web #3", "github octo/web #2"]);
  });
});

describe("The Backlog Filter for GitHub Work Items", () => {
  const filtered = async (query: string) => (await h.get(`/api/backlog${query}`)).body;
  const listed = async (query: string) => (await filtered(query)).workItems.map((w: Listed) => `${w.project} #${w.number}`);

  /** Three issues across two repositories, with issue types, labels and milestones. */
  async function seed() {
    h = await createHarness();
    h.github.add(
      { repo: "octo/web", number: 1, title: "Login page", labels: ["auth", "ui"], milestone: "v1.2", issueType: "Feature" },
      { repo: "octo/web", number: 2, title: "Token expiry", labels: ["auth"], issueType: "Bug" },
      { repo: "octo/api", number: 3, title: "Rate limits", milestone: "v2.0" },
    );
    await configureGitHub(["octo/web", "octo/api"]);
    await h.post("/api/backlog/refresh");
  }

  /** One ADO Work Item in Web and one GitHub issue in octo/web. */
  async function seedMixed() {
    h = await createHarness();
    h.ado.add({ id: 1, title: "A", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 2, title: "B" });
    await h.configure(["Web"], { repositories: ["octo/web"] });
    await h.post("/api/backlog/refresh");
  }

  test("offers issue types (or Issue), repositories, labels, milestones, and open and closed as States", async () => {
    await seed();
    expect((await filtered("")).facets).toEqual({
      projects: ["octo/api", "octo/web"],
      types: ["Bug", "Feature", "Issue"],
      tags: ["auth", "ui"],
      sprints: ["v1.2", "v2.0"],
      states: ["Closed", "Open"],
      linedUp: [],
    });
  });

  test("narrows by issue type, repository, label, milestone and State", async () => {
    await seed();
    expect(await listed("?types=Issue")).toEqual(["octo/api #3"]);
    expect(await listed("?project=octo/web")).toEqual(["octo/web #1", "octo/web #2"]);
    expect(await listed("?tag=auth")).toEqual(["octo/web #1", "octo/web #2"]);
    expect(await listed("?sprint=v2.0")).toEqual(["octo/api #3"]);
    expect(await listed("?state=Open")).toEqual(["octo/web #1", "octo/web #2", "octo/api #3"]);
    expect(await listed("?state=Closed")).toEqual([]);
    expect((await filtered("?state=Closed")).filter).toEqual({ state: ["Closed"] });
  });

  test("on a mixed board, each project offers its own Tracker's States", async () => {
    await seedMixed();

    expect((await filtered("")).facets.states).toEqual(["Active", "Closed", "Open"]);
    expect((await filtered("?project=Web")).facets.states).toEqual(["Active"]);
    expect((await filtered("?project=octo/web")).facets.states).toEqual(["Closed", "Open"]);
    expect((await filtered("?project=Web&state=Closed")).filter).toEqual({ project: "Web" });
  });

  test("a picked label, milestone, issue type or repository no longer offered is dropped", async () => {
    await seed();
    h.github.update("octo/web", 1, { labels: [], milestone: undefined, issueType: undefined });
    await configureGitHub(["octo/web"]);
    await h.post("/api/backlog/refresh");

    const res = await filtered("?project=octo/api&types=Feature&tag=ui&sprint=v1.2");
    expect(res.filter).toEqual({});
    expect(res.facets).toEqual({ projects: ["octo/web"], types: ["Bug", "Issue"], tags: ["auth"], sprints: [], states: ["Closed", "Open"], linedUp: [] });
  });

  test("an ADO type and a GitHub issue type of the same name are one type, which lists Work Items from both Trackers", async () => {
    h = await createHarness();
    h.ado.add({ id: 1, title: "A", type: "Bug", state: "Active", project: "Web" }, { id: 2, title: "B", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 3, title: "C", issueType: "Bug" }, { repo: "octo/web", number: 4, title: "D" });
    await h.configure(["Web"], { repositories: ["octo/web"] });
    await h.post("/api/backlog/refresh");

    expect((await filtered("")).facets.types).toEqual(["Bug", "Issue", "Task"]);
    expect((await listed("?types=Bug")).sort()).toEqual(["Web #1", "octo/web #3"]);
    expect((await listed("?types=Bug&types=Issue")).sort()).toEqual(["Web #1", "octo/web #3", "octo/web #4"]);
  });

  test("open and closed are dropped once no GitHub Work Item is left in the Backlog", async () => {
    await seedMixed();

    await h.configure(["Web"]);

    const res = await filtered("?state=Closed&state=Open");
    expect(res.facets.states).toEqual(["Active"]);
    expect(res.filter).toEqual({});
  });
});
