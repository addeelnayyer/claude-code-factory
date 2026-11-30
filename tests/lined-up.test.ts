import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
let dir: string | undefined;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const READY = "ready-for-agent";

const items = () => [
  { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
  { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
  { id: 3, title: "Rate limits", type: "Bug", state: "New", project: "Api" },
];

/**
 * ADO project Web with repo web-app bound to a real clone, and Work Items #1 and #2 in Web and #3 in Api, none tagged
 * Ready. Returns the Repo Binding's ID; Pipelines are added with `pipeline`.
 */
async function setUp(dbPath?: string) {
  h = await createHarness({ dbPath });
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(...items());
  await h.configure(["Web", "Api"]);
  await h.post("/api/backlog/refresh");
  const localPath = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
  return binding.body.id as number;
}

/** A Pipeline named `name` with Buckets in order: "=State" makes a Status Bucket, anything else a reviewed Prompt Bucket. */
async function pipeline(repoBindingId: number, name: string, specs: string[]) {
  const { id } = (await h.post("/api/pipelines", { name, repoBindingId })).body;
  const buckets: number[] = [];
  for (const spec of specs) {
    const body = spec.startsWith("=") ? { name: spec.slice(1), state: spec.slice(1) } : { name: spec, prompt: `${spec} {workItem}.` };
    const res = await h.post(`/api/pipelines/${id}/buckets`, body);
    expect(res.status).toBe(201);
    if ("prompt" in body) await h.review(res.body.id);
    buckets.push(res.body.id);
  }
  return { id: id as number, buckets };
}

const refresh = () => h.post("/api/backlog/refresh");
const backlog = async (query = "") => (await h.get(`/api/backlog${query}`)).body;
const backlogItem = async (id: number) => (await backlog()).workItems.find((w: { id: number }) => w.id === id);
const backlogIds = async (query = "") => (await backlog(query)).workItems.map((w: { id: number }) => w.id);
/** Where each placed Work Item is, by Bucket name. */
const placements = async () =>
  Object.fromEntries(
    (await h.get("/api/board")).body.pipelines.flatMap((p: any) => p.buckets.flatMap((b: any) => b.workItems.map((w: { id: number }) => [w.id, b.name]))),
  );
const tag = (id: number, ...tags: string[]) => h.ado.update(id, { tags });

describe("Lining Up", () => {
  test("a Backlog Work Item can be Lined Up for a Pipeline in its project, changed and cleared, and stays in the Backlog", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    const fixes = await pipeline(binding, "Fixes", ["=Active"]);

    expect((await h.lineUp([1], features.id)).status).toBe(200);
    expect((await backlogItem(1)).linedUp).toMatchObject({ pipelineId: features.id, pipeline: "Features" });
    expect((await backlogItem(2)).linedUp).toBeNull();

    expect((await h.lineUp([1], fixes.id)).status).toBe(200);
    expect((await backlogItem(1)).linedUp).toMatchObject({ pipelineId: fixes.id, pipeline: "Fixes" });

    expect((await h.lineUp([1], null)).status).toBe(200);
    expect((await backlogItem(1)).linedUp).toBeNull();
    expect(await backlogIds()).toEqual([1, 2, 3]);
  });

  test("several selected Work Items are Lined Up at once", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);

    expect((await h.lineUp([1, 2], features.id)).status).toBe(200);

    const items = (await backlog()).workItems;
    expect(items.map((w: any) => w.linedUp?.pipeline ?? null)).toEqual(["Features", "Features", null]);
  });

  test("is refused for a Pipeline in another project, changing none of the selected Work Items", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);

    const res = await h.lineUp([1, 3], features.id);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#3 is in the Api project, but Features works in Web.");
    expect((await backlogItem(1)).linedUp).toBeNull();
  });

  test("is refused for a Work Item that isn't in the Backlog, or a Pipeline or Work Item that doesn't exist", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active", "=Resolved"]);
    await h.put("/api/work-items/1/placement", { bucketId: features.buckets[0] });

    const placed = await h.lineUp([1], features.id);
    expect(placed.status).toBe(409);
    expect(placed.body.error).toBe("#1 is already in a Pipeline, so it can't be Lined Up.");
    expect((await h.lineUp([1], null)).status).toBe(409);

    expect((await h.lineUp([2], 999)).status).toBe(404);
    expect((await h.lineUp([999], features.id)).status).toBe(404);
    expect((await h.lineUp([], features.id)).status).toBe(400);
    expect((await h.put("/api/backlog/lined-up", { workItemIds: [2], pipelineId: "x" })).status).toBe(400);
  });

  test("survives Backlog refreshes and server restarts", async () => {
    dir = mkdtempSync(join(tmpdir(), "cco-lined-up-"));
    const dbPath = join(dir, "app.sqlite");
    const binding = await setUp(dbPath);
    const features = await pipeline(binding, "Features", ["=Active"]);
    await h.lineUp([1], features.id);

    await refresh();
    expect((await backlogItem(1)).linedUp).toMatchObject({ pipeline: "Features" });

    await h.close();
    h = await createHarness({ dbPath });
    h.ado.add(...items());
    await refresh();
    expect((await backlogItem(1)).linedUp).toMatchObject({ pipeline: "Features" });
  });

  test("shows why it's waiting: no Ready Tag, or the first Bucket isn't ready", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    const drafts = await pipeline(binding, "Drafts", []);
    const unwritten = (await h.post("/api/pipelines", { name: "Unwritten", repoBindingId: binding })).body.id;
    await h.post(`/api/pipelines/${unwritten}/buckets`, { name: "Plan", prompt: null });
    tag(2, READY);
    tag(3, READY);
    await refresh();

    await h.lineUp([1], features.id);
    await h.lineUp([2], unwritten);
    expect((await backlogItem(1)).linedUp.waiting).toBe("It doesn't have the ready-for-agent tag yet.");
    expect((await backlogItem(2)).linedUp.waiting).toBe("Plan has no Prompt yet. Write one to enable it.");

    await h.lineUp([2], drafts.id);
    expect((await backlogItem(2)).linedUp.waiting).toBe("Drafts has no Buckets yet.");
  });

  test("stops when the Pipeline is deleted", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", []);
    await h.lineUp([1], features.id);

    expect((await h.del(`/api/pipelines/${features.id}`)).status).toBe(204);

    expect((await backlogItem(1)).linedUp).toBeNull();
  });

  test("stops when a refresh no longer returns the Work Item, and isn't remembered when it comes back", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    await h.lineUp([1], features.id);

    h.ado.update(1, { assignedTo: "other@example.com" });
    await refresh();
    expect(await backlogIds()).toEqual([2, 3]);

    h.ado.update(1, { assignedTo: undefined });
    await refresh();
    expect((await backlogItem(1)).linedUp).toBeNull();
  });

  test("stops when a refresh shows the Work Item moved to another project", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    await h.lineUp([1], features.id);

    h.ado.update(1, { project: "Api" });
    await refresh();
    expect((await backlogItem(1)).linedUp).toBeNull();
  });

  test("stops when the Work Item is dragged into any Pipeline", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    const fixes = await pipeline(binding, "Fixes", ["=Active"]);
    await h.lineUp([1], features.id);

    expect((await h.put("/api/work-items/1/placement", { bucketId: fixes.buckets[0] })).status).toBe(200);
    expect(await placements()).toEqual({ 1: "Active" });
    // Cleaned Up later (it fell out of scope), it doesn't bring the old choice back.
    h.ado.update(1, { state: "Closed" });
    await refresh();
    expect((await h.post("/api/work-items/1/clean-up")).status).toBe(200);
    h.ado.update(1, { state: "Active" });
    await refresh();
    expect((await backlogItem(1)).linedUp).toBeNull();
  });
});

describe("Intake", () => {
  test("a Lined Up Work Item that already has the Ready Tag and a ready first Bucket enters straight away, and relays on", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active", "=Resolved"]);
    tag(1, READY);
    await refresh();

    expect((await h.lineUp([1], features.id)).status).toBe(200);

    expect(await backlogIds()).toEqual([2, 3]);
    // Like a dragged one, it moves on once ADO accepts the first Bucket's state.
    await h.arrivesIn(1, "Resolved");
    expect(h.ado.stateWrites).toEqual([
      { id: 1, state: "Active" },
      { id: 1, state: "Resolved" },
    ]);
  });

  test("a Lined Up Work Item enters on the refresh after it gets the Ready Tag, matched without regard to case", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["Plan"]);
    await h.lineUp([1], features.id);
    await refresh();
    expect(await placements()).toEqual({});

    tag(1, "Ready-For-Agent");
    expect((await refresh()).status).toBe(200);

    expect(await placements()).toEqual({ 1: "Plan" });
    expect((await h.settledRun(1)).status).toBe("finished");
  });

  test("a Lined Up Work Item enters once its Pipeline's first Bucket becomes ready", async () => {
    const binding = await setUp();
    const { id } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding })).body;
    const plan = (await h.post(`/api/pipelines/${id}/buckets`, { name: "Plan", prompt: null })).body.id;
    tag(1, READY);
    await refresh();
    await h.lineUp([1], id);
    expect(await placements()).toEqual({});

    await h.put(`/api/buckets/${plan}`, { name: "Plan", prompt: "Plan {workItem}." });
    expect(await placements()).toEqual({}); // its Allowlist awaits review
    await h.review(plan);

    expect(await placements()).toEqual({ 1: "Plan" });
    await h.settledRun(1);
  });

  test("Work Items enter oldest Lined Up first", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["Plan"]);
    await h.configure(["Web", "Api"], { runLimit: 1 });
    h.claude.hold();
    await h.lineUp([2], features.id);
    await h.lineUp([1], features.id);
    tag(1, READY);
    tag(2, READY);

    await refresh();

    const first = await h.claude.nextRun();
    expect(first.spec.prompt).toContain("/edit/2");
    first.succeed();
    const second = await h.claude.nextRun();
    expect(second.spec.prompt).toContain("/edit/1");
    second.succeed();
    await h.settledRun(1);
  });

  test("a Work Item whose first Bucket refuses it stays Lined Up and is tried again on the next refresh", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Resolved"]);
    h.ado.failStateWriteWith("TF401320: Rule Error for field State.");
    tag(1, READY);
    await refresh();
    await h.lineUp([1], features.id);
    expect(await placements()).toEqual({});
    expect((await backlogItem(1)).linedUp).toMatchObject({ pipeline: "Features" });

    h.ado.failStateWriteWith(null);
    await refresh();
    expect(await placements()).toEqual({ 1: "Resolved" });
  });

  test("a failed refresh runs no intake", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Resolved"]);
    await h.lineUp([1], features.id);
    tag(1, READY);
    h.ado.failWith("TF400813: not authorized");

    expect((await refresh()).status).toBe(502);
    expect(await placements()).toEqual({});
  });

  test("tells connected clients the board changed when Work Items enter on a refresh", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    await h.lineUp([1], features.id);
    tag(1, READY);
    const events = await h.events();

    await refresh();

    expect((await events.next("board.changed")).event).toBe("board.changed");
    events.close();
  });
});

describe("Blocked", () => {
  /** Makes #10 and #11 open Predecessors of #1, which is Ready and Lined Up for a Pipeline whose first Bucket is ready. */
  async function setUpBlocked() {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    h.ado.add(
      { id: 10, title: "Payments API", type: "Feature", state: "Active", project: "Api", assignedTo: "other@example.com" },
      { id: 11, title: "Card schema", type: "Task", state: "New", project: "Web", assignedTo: "other@example.com" },
    );
    h.ado.update(1, { tags: [READY], predecessors: [10, 11] });
    await refresh();
    expect((await h.lineUp([1], features.id)).status).toBe(200);
    return features;
  }

  test("a Blocked Lined Up Work Item doesn't enter, even with the Ready Tag and a ready first Bucket, and names its open Predecessors", async () => {
    await setUpBlocked();

    expect(await placements()).toEqual({});
    expect((await backlogItem(1)).linedUp.waiting).toBe("It's Blocked by #10 Payments API, #11 Card schema.");
  });

  test("enters on the refresh after its last open Predecessor is resolved, completed or removed", async () => {
    await setUpBlocked();

    h.ado.update(10, { state: "Resolved" });
    await refresh();
    expect(await placements()).toEqual({});
    expect((await backlogItem(1)).linedUp.waiting).toBe("It's Blocked by #11 Card schema.");

    h.ado.update(11, { state: "Removed" });
    await refresh();
    expect(await placements()).toEqual({ 1: "Active" });
    expect(await backlogIds()).toEqual([2, 3]);
  });

  test("enters on the refresh after the links to its open Predecessors are removed", async () => {
    await setUpBlocked();

    h.ado.update(1, { predecessors: [] });
    await refresh();
    expect(await placements()).toEqual({ 1: "Active" });
  });

  test("a Work Item already in a Pipeline that becomes Blocked or loses the Ready Tag is left where it is, unflagged", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["Plan", "=Active"]);
    h.ado.add({ id: 10, title: "Payments API", type: "Feature", state: "Active", project: "Api" });
    tag(1, READY);
    await refresh();
    h.claude.hold();
    await h.lineUp([1], features.id);
    const run = await h.claude.nextRun();

    h.ado.update(1, { tags: [], predecessors: [10] });
    await refresh();
    expect(await placements()).toEqual({ 1: "Plan" });

    run.succeed();
    await h.arrivesIn(1, "Active");
    expect(h.push.take()).toEqual([]);
  });

  test("dragging a Blocked Lined Up Work Item still enters it and stops it being Lined Up", async () => {
    const features = await setUpBlocked();

    expect((await h.put("/api/work-items/1/placement", { bucketId: features.buckets[0] })).status).toBe(200);

    expect(await placements()).toEqual({ 1: "Active" });
    expect(await backlogIds()).toEqual([2, 3]);
  });
});

describe("The Lined Up facet", () => {
  test("offers the Pipelines Backlog Work Items are Lined Up for, and narrows the Backlog to one", async () => {
    const binding = await setUp();
    const features = await pipeline(binding, "Features", ["=Active"]);
    const fixes = await pipeline(binding, "Fixes", ["=Active"]);
    await pipeline(binding, "Unused", ["=Active"]);
    await h.lineUp([1], features.id);
    await h.lineUp([2], fixes.id);

    expect((await backlog()).facets.linedUp).toEqual(["Features", "Fixes"]);
    expect(await backlogIds("?linedUp=Fixes")).toEqual([2]);
    expect(await backlogIds("?linedUp=Unused")).toEqual([1, 2, 3]);
    expect((await backlog("?linedUp=Unused")).filter).toEqual({});
  });
});

describe("GitHub Work Items", () => {
  /** The number of the one issue set up in each repository. */
  const NUMBER = 12;

  /**
   * GitHub repositories octo/web and octo/api in Settings, with a Pipeline Features on octo/web whose Buckets are `specs`,
   * and issues octo/web#12 and octo/api#12 (both NUMBER) in the Backlog. Returns the Pipeline and each issue's Work Item ID.
   */
  async function setUpGitHub(specs: string[]) {
    h = await createHarness();
    scratch = createScratch();
    await h.configure([], { organization: "", repositories: ["octo/web", "octo/api"] });
    h.github.add({ repo: "octo/web", number: NUMBER, title: "Login page" }, { repo: "octo/api", number: NUMBER, title: "Api twelve" });
    await refresh();
    const localPath = scratch.clone("web", "git@github.com:octo/web.git");
    const binding = await h.post("/api/repo-bindings", { tracker: "github", repo: "octo/web", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
    const { id } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
    const buckets = await h.addBuckets(id, specs);
    const items = (await backlog()).workItems as { id: number; project: string }[];
    const idIn = (repo: string) => items.find(w => w.project === repo)!.id;
    return { pipeline: { id: id as number, buckets }, web: idIn("octo/web"), api: idIn("octo/api") };
  }

  const label = (repo: string, ...labels: string[]) => h.github.update(repo, NUMBER, { labels });

  test("can be Lined Up only for a Pipeline of their own repository", async () => {
    const { pipeline, web, api } = await setUpGitHub(["Plan"]);

    const refused = await h.lineUp([web, api], pipeline.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("#12 is in octo/api, but Features works in octo/web.");
    expect((await backlogItem(web)).linedUp).toBeNull();

    expect((await h.lineUp([web], pipeline.id)).status).toBe(200);
    expect((await backlogItem(web)).linedUp).toMatchObject({ pipelineId: pipeline.id, pipeline: "Features" });
  });

  test("an ADO Work Item can't be Lined Up for a GitHub Pipeline", async () => {
    const { pipeline } = await setUpGitHub([]);
    await h.configure(["Web"], { repositories: ["octo/web", "octo/api"] });
    h.ado.add(items()[0]!);
    await refresh();

    const res = await h.lineUp([(await backlog()).workItems.find((w: any) => w.tracker === "ado").id], pipeline.id);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#1 is in Azure DevOps, but Features works in GitHub.");
  });

  test("waits for the Ready Tag as a label, then enters on the refresh after it's labelled, and relays on", async () => {
    const { pipeline, web } = await setUpGitHub(["Plan", "Implement"]);
    await h.lineUp([web], pipeline.id);
    expect((await backlogItem(web)).linedUp.waiting).toBe("It doesn't have the ready-for-agent label yet.");

    label("octo/web", "bug", "Ready-For-Agent");
    expect((await refresh()).status).toBe(200);

    await h.arrivesIn(web, "Implement");
    await h.endedRuns(web, 2);
    expect(h.claude.specs.map(s => s.prompt)).toEqual(["Plan https://github.com/octo/web/issues/12.", "Implement https://github.com/octo/web/issues/12."]);
    expect(await backlogIds()).not.toContain(web);
  });

  test("enters straight away when already labelled and its first Bucket can accept it", async () => {
    const { pipeline, web } = await setUpGitHub(["Plan"]);
    label("octo/web", READY);
    await refresh();

    expect((await h.lineUp([web], pipeline.id)).status).toBe(200);

    expect(await placements()).toEqual({ [web]: "Plan" });
    await h.settledRun(web);
  });

  test("waits while its first Bucket can't accept it, and enters once it can", async () => {
    const { pipeline, web } = await setUpGitHub(["?Plan"]);
    label("octo/web", READY);
    await refresh();
    await h.lineUp([web], pipeline.id);
    expect((await backlogItem(web)).linedUp.waiting).toBe("Plan's Allowlist hasn't been reviewed for its Prompt. Review it to enable the Bucket.");

    await h.review(pipeline.buckets[0]!);

    expect(await placements()).toEqual({ [web]: "Plan" });
    await h.settledRun(web);
  });

  test("waits while Blocked by an open issue, naming it, and enters once it's closed for either reason", async () => {
    const { pipeline, web } = await setUpGitHub(["Plan"]);
    h.github.add(
      { repo: "octo/api", number: 30, title: "Payments API", assignees: ["someone"] },
      { repo: "octo/web", number: 31, title: "Card schema", assignees: ["someone"] },
    );
    h.github.update("octo/web", NUMBER, {
      labels: [READY],
      blockedBy: [
        { repo: "octo/api", number: 30 },
        { repo: "octo/web", number: 31 },
      ],
    });
    await refresh();
    await h.lineUp([web], pipeline.id);
    expect((await backlogItem(web)).linedUp.waiting).toBe("It's Blocked by #30 Payments API, #31 Card schema.");

    h.github.update("octo/api", 30, { state: "closed", stateReason: "not_planned" });
    await refresh();
    expect(await placements()).toEqual({});
    expect((await backlogItem(web)).linedUp.waiting).toBe("It's Blocked by #31 Card schema.");

    h.github.update("octo/web", 31, { state: "closed" });
    await refresh();
    expect(await placements()).toEqual({ [web]: "Plan" });
    await h.settledRun(web);
  });

  test("enters on a refresh that can't reach Azure DevOps", async () => {
    const { pipeline, web } = await setUpGitHub(["Plan"]);
    await h.configure(["Web"], { repositories: ["octo/web", "octo/api"] });
    await h.lineUp([web], pipeline.id);
    label("octo/web", READY);
    h.ado.failWith("TF400813: not authorized");

    await refresh();

    expect(await placements()).toEqual({ [web]: "Plan" });
    await h.settledRun(web);
  });
});
