import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, openDatabase } from "../src/server/db.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

const refresh = () => h.post("/api/backlog/refresh");
const arrivals = async (query = "") => (await h.get(`/api/arrivals${query}`)).body as any[];
/** Every pending Arrival as its number, across the groups. */
const arrivalNumbers = async () => (await arrivals()).flatMap(g => g.arrivals.map((a: { number: number }) => a.number));

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });

const task = (id: number, project = "Web", extra: object = {}) => ({ id, title: `Task ${id}`, type: "Task", state: "Active", project, ...extra });

/** A Pipeline named `name` on a new Repo Binding made from `binding`; returns the Pipeline's id. */
async function pipelineOn(name: string, binding: object) {
  const { body } = await h.post("/api/repo-bindings", { ...binding, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
  return (await h.post("/api/pipelines", { name, repoBindingId: body.id })).body.id as number;
}

/** Adds a Pipeline named `name` on the first Repo Binding; returns its id. */
const anotherPipeline = async (name: string) => (await h.post("/api/pipelines", { name, repoBindingId: (await h.get("/api/repo-bindings")).body[0].id })).body.id as number;

/** A Pipeline on a new Repo Binding for ADO project Web's repo web-app. */
function adoPipeline() {
  h.ado.addRepo("Web", "web-app");
  return pipelineOn("Features", { project: "Web", repo: "web-app", localPath: scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app") });
}

/** A Pipeline on a new Repo Binding for GitHub repository octo/web. */
const gitHubPipeline = () => pipelineOn("Issues", { tracker: "github", repo: "octo/web", localPath: scratch.clone(`web-${crypto.randomUUID()}`, "git@github.com:octo/web.git") });

/** ADO projects Web and Api, on the database at `dbPath`, checked once with `existing` in the Backlog, and a Pipeline in Web. */
async function setUpAdoAt(dbPath: string | undefined, ...existing: ReturnType<typeof task>[]) {
  h = await createHarness({ dbPath });
  scratch = createScratch();
  h.ado.add(...existing);
  await h.configure(["Web", "Api"]);
  await refresh();
  return adoPipeline();
}

const setUpAdo = (...existing: ReturnType<typeof task>[]) => setUpAdoAt(undefined, ...existing);

/** GitHub repository octo/web, checked once with `existing` in the Backlog, and a Pipeline for it. */
async function setUpGitHub(...existing: { repo: string; number: number; title: string }[]) {
  h = await createHarness();
  scratch = createScratch();
  h.github.add(...existing);
  await h.configure([], { organization: "", repositories: ["octo/web"] });
  await refresh();
  return gitHubPipeline();
}

const issue = (number: number, extra: object = {}) => ({ repo: "octo/web", number, title: `Issue ${number}`, ...extra });

/** Runs `body` with a database file of its own, then closes the harness and removes the file. */
async function withDatabaseFile(body: (dbPath: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "cco-arrivals-"));
  try {
    await body(join(dir, "app.sqlite"));
  } finally {
    await h.close();
    h = undefined as unknown as Harness;
    rmSync(dir, { recursive: true, force: true });
  }
}

const migrationCreating = (table: string) => MIGRATIONS.find(m => m.includes(`CREATE TABLE ${table}`))!;

/** Takes the database at `dbPath` back to keeping first checks by Tracker, with `checked` having had theirs, and upgrades it. */
function upgradeFromTrackerFirstChecks(dbPath: string, ...checked: string[]) {
  const old = openDatabase(dbPath);
  old.exec("DROP TABLE project_awaiting_first_check; CREATE TABLE arrival_baseline (tracker TEXT PRIMARY KEY);");
  for (const tracker of checked) old.query("INSERT INTO arrival_baseline VALUES (?)").run(tracker);
  old.exec(migrationCreating("project_awaiting_first_check"));
  old.close();
}

describe("Becoming an Arrival", () => {
  test("in Azure DevOps, a Work Item newly assigned to the user or newly in scope becomes an Arrival", async () => {
    await setUpAdo(task(1, "Web", { assignedTo: "someone else" }), task(2, "Web", { state: "Closed" }));

    h.ado.update(1, { assignedTo: undefined });
    h.ado.update(2, { state: "Active" });
    await refresh();

    expect(await arrivalNumbers()).toEqual([1, 2]);
  });

  test("in GitHub, an issue newly created, newly assigned to the user or newly in scope becomes an Arrival", async () => {
    await setUpGitHub(issue(1), issue(2, { assignees: ["hubot"] }), issue(3, { state: "closed" }));

    h.github.add(issue(4));
    h.github.update("octo/web", 2, { assignees: ["octocat"] });
    h.github.update("octo/web", 3, { state: "open" });
    await refresh();

    expect((await arrivals()).map(g => [g.tracker, g.project])).toEqual([["github", "octo/web"]]);
    expect(await arrivalNumbers()).toEqual([2, 3, 4]);
  });

  test("a check that can't reach a Tracker produces no Arrivals for it, and the next one that can does", async () => {
    await setUpAdo();
    h.ado.add(task(1));
    h.ado.failWith("Azure DevOps is down");
    await refresh();
    expect(await arrivalNumbers()).toEqual([]);

    h.ado.failWith(null);
    await refresh();
    expect(await arrivalNumbers()).toEqual([1]);
  });

  test("a Work Item the Creation Cutoff keeps out of the Backlog is not an Arrival", async () => {
    await setUpAdo();
    await h.configure(["Web", "Api"], { creationCutoff: { kind: "last", days: 30 } });

    h.ado.add(task(1, "Web", { createdAt: "2020-01-01T00:00:00Z" }), task(2));
    await refresh();

    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("a project's Pipelines count whatever the case of its name", async () => {
    await setUpAdo();
    await h.configure(["web", "Api"]);

    h.ado.add(task(1, "web"));
    await refresh();

    const [group] = await arrivals();
    expect(group.arrivals.map((a: any) => a.number)).toEqual([1]);
    expect(group.pipelines.map((p: any) => p.name)).toEqual(["Features"]);
  });

  test("a Work Item seen under one case of its repository is not new under another", async () => {
    await setUpGitHub(issue(1));

    await h.configure([], { organization: "", repositories: ["Octo/Web"] });
    h.github.add({ ...issue(1), repo: "Octo/Web" });
    await refresh();

    expect(await arrivalNumbers()).toEqual([]);
  });

  test("Work Items without the Ready Tag, and Blocked ones, are Arrivals too, saying why they'd wait", async () => {
    await setUpAdo();
    h.ado.add(
      task(1),
      task(2, "Web", { tags: ["ready-for-agent"], predecessors: [9] }),
      task(3, "Web", { tags: ["Ready-For-Agent"] }),
      task(9, "Web", { title: "Cut-over", assignedTo: "someone else" }),
    );
    await refresh();

    const [web] = await arrivals();
    expect(web.arrivals.map((a: any) => [a.number, a.waiting])).toEqual([
      [1, "No ready-for-agent tag"],
      [2, "Blocked by #9 Cut-over"],
      [3, null],
    ]);
  });

  test("the Backlog already there when this ships is not an Arrival, even if it drops out at the first check and returns", () =>
    withDatabaseFile(async dbPath => {
      const old = openDatabase(dbPath);
      old.exec("DROP TABLE arrival; DROP TABLE project_awaiting_first_check; DROP TABLE seen_work_item;");
      old
        .query(`INSERT INTO work_item (id, title, type, state, tags, project, url, tracker, scope, number) VALUES (1, 'Task 1', 'Task', 'Active', '[]', 'Web', 'u', 'ado', 'contoso', 1)`)
        .run();
      old.exec(migrationCreating("seen_work_item"));
      old.exec(migrationCreating("project_awaiting_first_check"));
      old.close();

      await setUpAdoAt(dbPath);
      h.ado.add(task(1), task(2));
      await refresh();

      expect(await arrivalNumbers()).toEqual([2]);
    }));

  test("Arrivals from checks made while nobody is looking pile up", async () => {
    await setUpAdo();
    h.ado.add(task(1));
    await refresh();
    h.ado.add(task(2));
    await refresh();

    expect(await arrivalNumbers()).toEqual([1, 2]);
  });

  test("pending Arrivals survive a server restart", () =>
    withDatabaseFile(async dbPath => {
      await setUpAdoAt(dbPath);
      h.ado.add(task(1));
      await refresh();
      await h.close();

      h = await createHarness({ dbPath });
      expect(await arrivalNumbers()).toEqual([1]);

      h.ado.add(task(1));
      await refresh();
      expect(await arrivalNumbers()).toEqual([1]);
    }));
});

describe("A Settings change brings no Arrivals", () => {
  test("adding an ADO project records its Work Items as seen, and one new at the next check still arrives", async () => {
    h = await createHarness();
    scratch = createScratch();
    await h.configure(["Api"]);
    await refresh();
    await adoPipeline();
    h.ado.add(task(1));

    await h.configure(["Api", "Web"]);
    await refresh();
    expect(await arrivalNumbers()).toEqual([]);

    h.ado.add(task(2));
    await refresh();
    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("adding a GitHub repository records its issues as seen, and one new at the next check still arrives", async () => {
    h = await createHarness();
    scratch = createScratch();
    await h.configure([], { organization: "", repositories: ["octo/api"] });
    await refresh();
    h.github.add(issue(1));

    await h.configure([], { organization: "", repositories: ["octo/api", "octo/web"] });
    await gitHubPipeline();
    await refresh();
    expect(await arrivalNumbers()).toEqual([]);

    h.github.add(issue(2));
    await refresh();
    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("widening the Creation Cutoff shows older Work Items without making them Arrivals", async () => {
    await setUpAdo();
    await h.configure(["Web", "Api"], { creationCutoff: { kind: "last", days: 30 } });
    h.ado.add(task(1, "Web", { createdAt: "2020-01-01T00:00:00Z" }));
    await refresh();

    await h.configure(["Web", "Api"], { creationCutoff: { kind: "all" } });
    await refresh();
    expect((await h.get("/api/backlog")).body.workItems.map((w: { number: number }) => w.number)).toEqual([1]);
    expect(await arrivalNumbers()).toEqual([]);

    h.ado.add(task(2));
    await refresh();
    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("a Work Item new in a project already covered still arrives at the check that follows adding another", async () => {
    await setUpAdo();
    h.ado.add(task(1));

    await h.configure(["Web", "Api", "Mobile"]);
    await refresh();

    expect(await arrivalNumbers()).toEqual([1]);
  });

  test("a project taken out of Settings and added back brings no Arrivals", async () => {
    await setUpAdo();
    await h.configure(["Api"]);
    h.ado.add(task(1));

    await h.configure(["Web", "Api"]);
    await refresh();

    expect(await arrivalNumbers()).toEqual([]);
  });

  test("a project taken out of Settings during a check brings no Arrivals when added back", async () => {
    await setUpAdo();
    const release = h.ado.holdListings();
    const underWay = refresh();
    await h.configure(["Api"]);
    release();
    await underWay;
    h.ado.add(task(1));

    await h.configure(["Web", "Api"]);
    await refresh();

    expect(await arrivalNumbers()).toEqual([]);
  });

  test("a GitHub repository added back after being the last one brings no Arrivals", async () => {
    await setUpGitHub();
    await h.configure(["Api"]);
    h.github.add(issue(1));

    await h.configure([], { organization: "", repositories: ["octo/web"] });
    await refresh();

    expect(await arrivalNumbers()).toEqual([]);
  });

  test("a project already checked before this upgrade isn't checked anew", () =>
    withDatabaseFile(async dbPath => {
      await setUpAdoAt(dbPath);
      await h.close();
      upgradeFromTrackerFirstChecks(dbPath, "ado");

      h = await createHarness({ dbPath });
      h.ado.add(task(1));
      await refresh();

      expect(await arrivalNumbers()).toEqual([1]);
    }));

  test("a project whose Tracker had no first check before this upgrade only records at its first", () =>
    withDatabaseFile(async dbPath => {
      await setUpAdoAt(dbPath);
      await h.close();
      upgradeFromTrackerFirstChecks(dbPath);

      h = await createHarness({ dbPath });
      h.ado.add(task(1));
      await refresh();
      expect(await arrivalNumbers()).toEqual([]);

      h.ado.add(task(2));
      await refresh();
      expect(await arrivalNumbers()).toEqual([2]);
    }));
});

describe("The pending Arrivals", () => {
  test("are grouped by project and Tracker, each group with its project's Pipelines in order", async () => {
    await setUpAdo();
    await anotherPipeline("Fixes");
    await h.configure(["Web", "Api"], { repositories: ["octo/web"] });
    await refresh(); // GitHub's first check
    await gitHubPipeline();

    h.ado.add(task(1), task(2));
    h.github.add(issue(7));
    await refresh();

    expect(
      (await arrivals()).map(g => ({ tracker: g.tracker, project: g.project, pipelines: g.pipelines.map((p: { name: string }) => p.name), numbers: g.arrivals.map((a: { number: number }) => a.number) })),
    ).toEqual([
      { tracker: "github", project: "octo/web", pipelines: ["Issues"], numbers: [7] },
      { tracker: "ado", project: "Web", pipelines: ["Features", "Fixes"], numbers: [1, 2] },
    ]);
  });

  test("are in Backlog Order, whatever the Backlog Filter", async () => {
    await setUpAdo();
    h.ado.add(task(1, "Web", { createdAt: "2026-03-01T00:00:00Z" }), task(2, "Web", { createdAt: "2026-02-01T00:00:00Z" }), task(3, "Web", { createdAt: "2026-04-01T00:00:00Z" }));
    await refresh();

    const numbers = async (query: string) => (await arrivals(query))[0].arrivals.map((a: { number: number }) => a.number);
    expect(await numbers("")).toEqual([2, 1, 3]);
    expect(await numbers("?order=newest")).toEqual([3, 1, 2]);
    expect(await numbers("?order=oldest&project=Api&q=nothing")).toEqual([2, 1, 3]);
  });
});

describe("The Backlog", () => {
  const backlogArrivals = async () => (await h.get("/api/backlog")).body.workItems.map((w: { id: number; arrival: boolean }) => [w.id, w.arrival]);

  test("says which of its Work Items are pending Arrivals, until each one ends", async () => {
    await setUpAdo(task(1));
    h.ado.add(task(2), task(3));
    await refresh();
    expect(await backlogArrivals()).toEqual([[1, false], [2, true], [3, true]]);

    await h.post("/api/arrivals/pass", { workItemIds: [2] });
    expect(await backlogArrivals()).toEqual([[1, false], [2, false], [3, true]]);
  });
});

describe("Lining Up Arrivals", () => {
  test("the ones Lined Up stop being Arrivals and follow the normal process; the rest stay pending", async () => {
    const features = await setUpAdo();
    await h.addBuckets(features, ["=Active"]);
    h.ado.add(task(1), task(2, "Web", { tags: ["ready-for-agent"] }), task(3));
    await refresh();

    expect((await h.lineUp([1, 2], features)).status).toBe(200);

    expect(await arrivalNumbers()).toEqual([3]);
    expect(await h.bucketOf(2)).toBe("Active");
    expect(await h.bucketOf(1)).toBeUndefined();

    h.ado.update(1, { tags: ["ready-for-agent"] });
    await refresh();
    expect(await h.bucketOf(1)).toBe("Active");
    expect(await arrivalNumbers()).toEqual([3]);
  });

  test("a refused Line Up leaves every Arrival pending, and so does clearing a Pipeline", async () => {
    const features = await setUpAdo();
    h.ado.add(task(1), task(2, "Api"));
    await refresh();

    expect((await h.lineUp([1, 2], features)).status).toBe(409);
    expect((await h.lineUp([1], null)).status).toBe(200);

    expect(await arrivalNumbers()).toEqual([1]);
  });
});

describe("An Arrival ending on its own", () => {
  test("an Arrival dragged into a Pipeline stops being one", async () => {
    const features = await setUpAdo();
    const [active] = await h.addBuckets(features, ["=Active"]);
    h.ado.add(task(1), task(2));
    await refresh();

    expect((await move(1, active!)).status).toBe(200);

    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("Arrivals end with their project's last Pipeline, stay in the Backlog, and aren't offered again if a Pipeline is created later", async () => {
    const features = await setUpAdo();
    h.ado.add(task(1));
    await refresh();

    expect((await h.del(`/api/pipelines/${features}`)).status).toBe(204);

    expect(await arrivalNumbers()).toEqual([]);
    expect((await h.get("/api/backlog")).body.workItems.map((w: { number: number }) => w.number)).toEqual([1]);

    await h.post("/api/pipelines", { name: "Again", repoBindingId: (await h.get("/api/repo-bindings")).body[0].id });
    await refresh();
    expect(await arrivalNumbers()).toEqual([]);
  });

  test("deleting a Pipeline while its project has another leaves its Arrivals pending", async () => {
    const features = await setUpAdo();
    await h.post("/api/pipelines", { name: "Fixes", repoBindingId: (await h.get("/api/repo-bindings")).body[0].id });
    h.ado.add(task(1));
    await refresh();

    await h.del(`/api/pipelines/${features}`);

    expect(await arrivalNumbers()).toEqual([1]);
  });

  test("a Pipeline in another project leaves an Arrival to end with its own project's", async () => {
    const features = await setUpAdo();
    h.ado.addRepo("Api", "api-repo");
    await pipelineOn("Api work", { project: "Api", repo: "api-repo", localPath: scratch.clone(`api-repo-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Api/_git/api-repo") });
    h.ado.add(task(1), task(2, "Api"));
    await refresh();

    await h.del(`/api/pipelines/${features}`);

    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("an Arrival Lined Up from the Backlog stops being one, and doesn't return when it stops being Lined Up", async () => {
    const features = await setUpAdo();
    h.ado.add(task(1));
    await refresh();

    await h.lineUp([1], features);
    await h.lineUp([1], null);
    await refresh();

    expect(await arrivalNumbers()).toEqual([]);
  });

  test("an Arrival that leaves the Backlog by being closed, reassigned or going out of scope ends, and isn't offered again if it returns", async () => {
    await setUpAdo();
    h.ado.add(task(1), task(2), task(3));
    await refresh();
    expect(await arrivalNumbers()).toEqual([1, 2, 3]);

    h.ado.update(1, { state: "Closed" });
    await refresh();
    expect(await arrivalNumbers()).toEqual([2, 3]);

    h.ado.update(2, { assignedTo: "someone else" });
    await refresh();
    expect(await arrivalNumbers()).toEqual([3]);

    await h.configure(["Api"]);
    expect(await arrivalNumbers()).toEqual([]);

    h.ado.update(1, { state: "Active" });
    h.ado.update(2, { assignedTo: undefined });
    await h.configure(["Web", "Api"]);
    await refresh();
    expect(await arrivalNumbers()).toEqual([]);
  });

  test("a Work Item that comes back to the Backlog after Clean Up is not an Arrival, whether or not it was one", async () => {
    const features = await setUpAdo(task(1));
    const [active] = await h.addBuckets(features, ["=Active"]);
    h.ado.add(task(2));
    await refresh();
    await move(1, active!);
    await move(2, active!);

    for (const id of [1, 2]) expect((await h.post(`/api/work-items/${id}/clean-up`, (await h.get(`/api/work-items/${id}/clean-up`)).body)).status).toBe(200);
    await refresh();

    expect(await h.bucketOf(1)).toBeUndefined();
    expect(await arrivalNumbers()).toEqual([]);
  });

  test("a Work Item that dropped out of the Backlog and returned is not an Arrival", async () => {
    await setUpAdo(task(1));

    h.ado.update(1, { state: "Closed" });
    await refresh();
    h.ado.update(1, { state: "Active" });
    await refresh();

    expect(await arrivalNumbers()).toEqual([]);
  });

  test("an Arrival that moves to a project with no Pipeline ends, and isn't offered again if it moves back", async () => {
    await setUpAdo();
    h.ado.add(task(1), task(2));
    await refresh();

    h.ado.update(1, { project: "Api" });
    await refresh();
    expect(await arrivalNumbers()).toEqual([2]);

    h.ado.update(1, { project: "Web" });
    await refresh();
    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("an Arrival a narrower Creation Cutoff takes out of the Backlog ends, and isn't offered again when the cutoff is widened", async () => {
    await setUpAdo();
    h.ado.add(task(1, "Web", { createdAt: "2020-01-01T00:00:00Z" }), task(2));
    await refresh();
    expect(await arrivalNumbers()).toEqual([1, 2]);

    await h.configure(["Web", "Api"], { creationCutoff: { kind: "last", days: 30 } });
    expect(await arrivalNumbers()).toEqual([2]);

    await h.configure(["Web", "Api"]);
    await refresh();
    expect(await arrivalNumbers()).toEqual([2]);
  });
});

describe("The Pipeline an Arrival's picker starts on", () => {
  const startingPipeline = async () => (await arrivals())[0].startingPipelineId;

  test("is the one last used to Line Up that project's Arrivals", async () => {
    await setUpAdo();
    const fixes = await anotherPipeline("Fixes");
    h.ado.add(task(1), task(2));
    await refresh();

    await h.lineUp([1], fixes);

    expect(await startingPipeline()).toBe(fixes);
  });

  test("counts a Line Up from the Backlog, of a Work Item that isn't an Arrival", async () => {
    await setUpAdo(task(1));
    const fixes = await anotherPipeline("Fixes");
    h.ado.add(task(2));
    await refresh();

    await h.lineUp([1], fixes);

    expect(await arrivalNumbers()).toEqual([2]);
    expect(await startingPipeline()).toBe(fixes);
  });

  test("is the project's first Pipeline when it has no history", async () => {
    const features = await setUpAdo();
    await anotherPipeline("Fixes");
    h.ado.add(task(1));
    await refresh();

    expect(await startingPipeline()).toBe(features);
  });

  test("is the project's first Pipeline when the last used no longer exists, not the one used before it", async () => {
    const features = await setUpAdo();
    const fixes = await anotherPipeline("Fixes");
    const hotfixes = await anotherPipeline("Hotfixes");
    h.ado.add(task(1), task(2), task(3));
    await refresh();
    await h.lineUp([1], fixes);
    await h.lineUp([2], hotfixes);

    expect((await h.del(`/api/pipelines/${hotfixes}`)).status).toBe(204);

    expect(await startingPipeline()).toBe(features);
  });

  test("isn't changed by a refused Line Up or by clearing a Pipeline", async () => {
    await setUpAdo();
    const fixes = await anotherPipeline("Fixes");
    const hotfixes = await anotherPipeline("Hotfixes");
    h.ado.add(task(1), task(2), task(3, "Api"));
    await refresh();
    await h.lineUp([1], fixes);

    expect((await h.lineUp([2, 3], hotfixes)).status).toBe(409);
    expect((await h.lineUp([1], null)).status).toBe(200);

    expect(await startingPipeline()).toBe(fixes);
  });

  test("is remembered for each project apart, whatever the case of its name", async () => {
    const features = await setUpAdo();
    await h.configure(["web", "Api"], { repositories: ["octo/web"] });
    await refresh(); // GitHub's first check
    const issues = await gitHubPipeline();
    h.ado.add(task(1, "web"), task(2, "web"));
    h.github.add(issue(7));
    await refresh();

    await h.lineUp([1], features);

    expect((await arrivals()).map(g => [g.project, g.startingPipelineId])).toEqual([
      ["octo/web", issues],
      ["web", features],
    ]);
  });
});

describe("Lining Up section by section", () => {
  test("a refused Line Up leaves its section pending, and doesn't affect another section's", async () => {
    const features = await setUpAdo();
    await h.configure(["Web", "Api"], { repositories: ["octo/web"] });
    await refresh(); // GitHub's first check
    const issues = await gitHubPipeline();
    h.ado.add(task(1));
    h.github.add(issue(7));
    await refresh();
    const [gitHub, ado] = await arrivals();

    expect((await h.lineUp(ado.arrivals.map((a: any) => a.id), issues)).status).toBe(409);
    expect((await h.lineUp(gitHub.arrivals.map((a: any) => a.id), issues)).status).toBe(200);

    expect((await arrivals()).map(g => [g.project, g.startingPipelineId])).toEqual([["Web", features]]);
    expect(await arrivalNumbers()).toEqual([1]);
  });
});

describe("Passing on Arrivals", () => {
  const pass = (workItemIds: unknown) => h.post("/api/arrivals/pass", { workItemIds });

  test("the ones Passed stop being Arrivals and aren't offered again; the rest stay pending", async () => {
    await setUpAdo();
    h.ado.add(task(1), task(2), task(3));
    await refresh();

    expect((await pass([1, 2])).status).toBe(200);
    expect(await arrivalNumbers()).toEqual([3]);

    await refresh();
    expect(await arrivalNumbers()).toEqual([3]);
  });

  test("a Passed Work Item stays in the Backlog, unchanged in its Tracker, and can still be Lined Up", async () => {
    const features = await setUpAdo();
    await h.addBuckets(features, ["=Active"]);
    h.ado.add(task(1, "Web", { tags: ["ready-for-agent"] }), task(2));
    await refresh();

    await pass([1]);

    expect((await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id)).toEqual([1, 2]);
    expect(h.ado.stateChanges()).toEqual([]);
    expect(h.ado.comments).toEqual([]);

    expect((await h.lineUp([1], features)).status).toBe(200);
    expect(await h.bucketOf(1)).toBe("Active");
  });

  test("Passing is pushed over the event stream", async () => {
    await setUpAdo();
    h.ado.add(task(1));
    await refresh();
    const events = await h.events();

    await pass([1]);

    await events.next("board.changed");
    expect(await arrivalNumbers()).toEqual([]);
    events.close();
  });

  test("Passing nothing is refused, and an Arrival that has already ended is no error", async () => {
    await setUpAdo();
    h.ado.add(task(1));
    await refresh();

    expect((await pass([])).status).toBe(400);
    expect((await pass("1")).status).toBe(400);
    expect(await arrivalNumbers()).toEqual([1]);

    expect((await pass([1])).status).toBe(200);
    expect((await pass([1])).status).toBe(200);
  });
});

describe("Announcing Arrivals", () => {
  test("a new Arrival is pushed over the event stream, with no Sticky Notification or Chime", async () => {
    await setUpAdo();
    await h.post("/api/push/subscriptions", { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } });
    const events = await h.events();

    h.ado.add(task(1));
    await refresh();

    await events.next("backlog.refreshed");
    expect(await arrivalNumbers()).toEqual([1]);
    expect(h.push.take()).toEqual([]);
    expect(h.chime.plays).toBe(0);
    events.close();
  });

  test("Lining Up an Arrival is pushed over the event stream too", async () => {
    const features = await setUpAdo();
    h.ado.add(task(1));
    await refresh();
    const events = await h.events();

    await h.lineUp([1], features);

    await events.next("board.changed");
    expect(await arrivalNumbers()).toEqual([]);
    events.close();
  });

  test("a Work Item created between two checks, in a project with a Pipeline, becomes an Arrival", async () => {
    await setUpAdo(task(1));

    h.ado.add(task(2));
    await refresh();

    expect(await arrivalNumbers()).toEqual([2]);
  });

  test("a Tracker's first successful check produces no Arrivals, even when it lists nothing", async () => {
    await setUpAdo();
    expect(await arrivalNumbers()).toEqual([]);

    h.ado.add(task(1));
    await refresh();

    expect(await arrivalNumbers()).toEqual([1]);
  });

  test("a Work Item in a project with no Pipeline is not an Arrival, and doesn't become one when a Pipeline is created", async () => {
    await setUpAdo();
    h.ado.add(task(1, "Api"));
    await refresh();
    expect(await arrivalNumbers()).toEqual([]);

    h.ado.addRepo("Api", "api-repo");
    await pipelineOn("Api work", { project: "Api", repo: "api-repo", localPath: scratch.clone(`api-repo-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Api/_git/api-repo") });
    await refresh();

    expect(await arrivalNumbers()).toEqual([]);
  });
});
