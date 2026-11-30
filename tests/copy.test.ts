import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { riskOf } from "../src/server/board.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch> | undefined;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

/** ADO project Web with repo web-app bound to a real clone, an empty Pipeline Features on it, and Work Items. */
async function setUp(opts: { dbPath?: string } = {}) {
  h = await createHarness(opts);
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.addRepo("Api", "api");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
  );
  await h.configure(["Web", "Api"], { repositories: ["octo/web"] });
  await h.post("/api/backlog/refresh");
  ({ repoBindingId: ownBinding } = await bind({ project: "Web", repo: "web-app" }, "https://dev.azure.com/contoso/Web/_git/web-app"));
  const { id } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: ownBinding })).body;
  return { pipelineId: id as number, repoBindingId: ownBinding };
}

/** The Repo Binding of Features, the Pipeline `setUp` makes. */
let ownBinding: number;

/** Binds a repository to a clone of its own, answering the Repo Binding's ID and the clone's path. */
async function bind(binding: { tracker?: string; project?: string; repo: string }, origin: string) {
  const localPath = scratch!.clone(`${binding.repo.replace("/", "-")}-${crypto.randomUUID()}`, origin);
  const res = await h.post("/api/repo-bindings", { ...binding, localPath, baseBranch: "main", worktreeRoot: scratch!.dir("worktrees") });
  expect(res.status).toBe(201);
  return { repoBindingId: res.body.id as number, localPath };
}
const bindApi = () => bind({ project: "Api", repo: "api" }, "https://dev.azure.com/contoso/Api/_git/api");
const bindGitHub = () => bind({ tracker: "github", repo: "octo/web" }, "git@github.com:octo/web.git");

const board = async () => (await h.get("/api/board")).body;
const pipelineNamed = async (name: string) => (await board()).pipelines.find((p: { name: string }) => p.name === name);
/** Copies the Pipeline, onto Features' own Repo Binding unless the body says otherwise. */
const copy = (pipelineId: number, body: object) => h.post(`/api/pipelines/${pipelineId}/copy`, { repoBindingId: ownBinding, ...body });
/** A Bucket as the board shows it, less what's only its own: its ID and Work Items. */
const shape = ({ id, workItems, ...bucket }: any) => bucket;
const backlogItem = async (id: number) => (await h.get("/api/backlog")).body.workItems.find((w: { id: number }) => w.id === id);
/**
 * Moves the Work Item and, when the move starts a Run, fails it and waits for it to end, so the Work Item stays in that
 * Bucket instead of advancing on its own, as a finished Run would.
 */
async function move(workItemId: number, bucketId: number) {
  h.claude.hold();
  const res = await h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
  expect(res.status).toBe(200);
  (await h.claude.nextRun()).exit("Claude crashed.");
  await h.settledRun(workItemId);
}

describe("Copying a Pipeline onto its own Repo Binding", () => {
  test("makes a new Pipeline with the same Buckets in the same order, each with every setting", async () => {
    const { pipelineId, repoBindingId } = await setUp();
    h.proposer.patterns = ["Edit", "Bash(bun test:*)"];
    const [, implement, closed] = await h.addBuckets(pipelineId, ["Analyze", "?Implement", "=Closed"]);
    await h.proposal(implement!);
    await h.put(`/api/buckets/${closed}`, { name: "Done", state: "Closed" });
    const tuned = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Report", prompt: "Report on {workItem}.", effort: "high", postResult: true });
    await h.review(tuned.body.id);
    await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Later", prompt: null });

    const res = await copy(pipelineId, { name: "Features (copy)", states: { [closed!]: "Closed" } });

    expect(res.status).toBe(201);
    const original = await pipelineNamed("Features");
    const copied = await pipelineNamed("Features (copy)");
    expect(copied.id).toBe(res.body.id);
    expect(copied.id).not.toBe(pipelineId);
    expect(copied.repoBindingId).toBe(repoBindingId);
    expect(copied.buckets.map(shape)).toEqual(original.buckets.map(shape));
    expect(copied.buckets.map((b: any) => [b.name, b.kind, b.prompt ?? b.state ?? null])).toEqual([
      ["Analyze", "prompt", "Analyze {workItem}."],
      ["Implement", "prompt", "Implement {workItem}."],
      ["Done", "status", "Closed"],
      ["Report", "prompt", "Report on {workItem}."],
      ["Later", "prompt", null],
    ]);
    expect(copied.buckets[3]).toMatchObject({ effort: "high", postResult: true });
    expect(copied.buckets.map((b: { id: number }) => b.id)).not.toContain(original.buckets[0].id);
  });

  test("copies each Prompt Bucket's Allowlist entry for entry, keeping its review: awaiting review stays awaiting review", async () => {
    const { pipelineId } = await setUp();
    h.proposer.patterns = ["Edit"];
    const [analyze, implement] = await h.addBuckets(pipelineId, ["Analyze", "?Implement"]);
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", "Bash(bun test)", "WebFetch(domain:example.com)"] });
    await h.proposal(implement!);
    const proposals = h.proposer.requests.length;

    const { id } = (await copy(pipelineId, { name: "Fixes" })).body;

    const [copiedAnalyze, copiedImplement] = (await pipelineNamed("Fixes")).buckets;
    expect(copiedAnalyze.allowlist).toEqual(["Read", "Bash(bun test)", "WebFetch(domain:example.com)"]);
    expect(copiedAnalyze.review).toBeNull();
    expect(copiedImplement.review).toEqual((await pipelineNamed("Features")).buckets[1].review);
    expect(copiedImplement.review.status).toBe("proposed");
    expect(copiedImplement.review.entries).toContainEqual({ pattern: "Edit", proposed: true });
    expect(h.proposer.requests).toHaveLength(proposals); // Claude isn't asked again
    expect(id).toBeNumber();
  });

  test("a Bucket still awaiting Claude's proposal gets a proposal of its own", async () => {
    const { pipelineId } = await setUp();
    h.proposer.hold();
    const [implement] = await h.addBuckets(pipelineId, ["?Implement"]);
    const forOriginal = await h.proposer.nextProposal();

    await copy(pipelineId, { name: "Fixes" });

    const forCopy = await h.proposer.nextProposal();
    expect(forCopy.request).toEqual(forOriginal.request);
    forCopy.answer(["Edit"]);
    const copied = (await pipelineNamed("Fixes")).buckets[0];
    expect(await h.proposal(copied.id)).toMatchObject({ status: "proposed", entries: expect.arrayContaining([{ pattern: "Edit", proposed: true }]) });
    expect((await pipelineNamed("Features")).buckets[0].review).toEqual({ status: "proposing" });
    forOriginal.answer([]);
    expect((await h.proposal(implement!)).entries).not.toContainEqual({ pattern: "Edit", proposed: true });
  });

  test("brings nothing else: the copy starts out empty, and can be Lined Up for straight away", async () => {
    const { pipelineId } = await setUp();
    const [analyze] = await h.addBuckets(pipelineId, ["Analyze", "Implement"]);
    await move(1, analyze!);
    expect((await h.lineUp([2], pipelineId)).status).toBe(200);

    const res = await copy(pipelineId, { name: "Fixes" });

    expect(res.status).toBe(201);
    const copied = await pipelineNamed("Fixes");
    expect(copied.buckets.map((b: any) => b.workItems)).toEqual([[], []]);
    expect((await backlogItem(2)).linedUp).toMatchObject({ pipelineId });
    expect((await h.get(`/api/work-items/1/runs`)).body.runs).toHaveLength(1);
    expect((await h.lineUp([2], copied.id)).status).toBe(200);
    expect((await backlogItem(2)).linedUp).toMatchObject({ pipelineId: copied.id, pipeline: "Fixes" });
  });

  test("leaves each Pipeline independent: editing or deleting either never touches the other", async () => {
    const { pipelineId } = await setUp();
    const [analyze, closed] = await h.addBuckets(pipelineId, ["Analyze", "=Closed"]);
    const { id } = (await copy(pipelineId, { name: "Fixes", states: { [closed!]: "Closed" } })).body;
    const before = (await pipelineNamed("Fixes")).buckets;

    await h.put(`/api/buckets/${analyze}`, { name: "Study", prompt: "Study {workItem}." });
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Edit"] });
    expect((await pipelineNamed("Fixes")).buckets).toEqual(before);
    expect((await h.del(`/api/pipelines/${pipelineId}`)).status).toBe(204);
    expect((await pipelineNamed("Fixes")).buckets).toEqual(before);

    const again = (await copy(id, { name: "Chores", states: { [before[1].id]: "Closed" } })).body.id;
    const chores = (await pipelineNamed("Chores")).buckets;
    await h.del(`/api/buckets/${before[1].id}`);
    await h.put(`/api/buckets/${before[0].id}`, { name: "Look", prompt: "Look at {workItem}." });
    expect((await pipelineNamed("Chores")).buckets).toEqual(chores);
    expect((await h.del(`/api/pipelines/${again}`)).status).toBe(204);
    expect((await pipelineNamed("Fixes")).buckets.map((b: any) => b.name)).toEqual(["Look"]);
  });

  test("is refused without a name, as creating a Pipeline is, or for a Pipeline that doesn't exist", async () => {
    const { pipelineId } = await setUp();

    const blank = await copy(pipelineId, { name: "  " });
    expect(blank.status).toBe(400);
    expect(blank.body.error).toBe("Enter a name for the Pipeline.");
    expect((await copy(pipelineId, {})).status).toBe(400);
    expect((await copy(999, { name: "Fixes" })).status).toBe(404);
    expect((await board()).pipelines.map((p: { name: string }) => p.name)).toEqual(["Features"]);
  });

  test("trims the name", async () => {
    const { pipelineId } = await setUp();
    const { id } = (await copy(pipelineId, { name: "  Fixes " })).body;
    expect((await board()).pipelines.find((p: { id: number }) => p.id === id).name).toBe("Fixes");
  });

  test("leaves no half-made Pipeline when a step fails", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const { pipelineId } = await setUp({ dbPath });
    await h.addBuckets(pipelineId, ["Analyze", "Implement"]);
    await h.close();
    // The disk fills up as the copy's Allowlists are written.
    const db = new Database(dbPath);
    db.exec(`CREATE TRIGGER disk_full AFTER INSERT ON allowlist_entry WHEN (SELECT COUNT(*) FROM pipeline) > 1
             BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    db.close();
    h = await createHarness({ dbPath });

    await expect(copy(pipelineId, { name: "Fixes" })).rejects.toThrow("disk full");

    const { pipelines } = await board();
    expect(pipelines.map((p: { name: string }) => p.name)).toEqual(["Features"]);
  });
});

describe("Copying a Pipeline onto another Repo Binding", () => {
  test("onto the original's own Repo Binding keeps each review, asking Claude nothing", async () => {
    const { pipelineId, repoBindingId } = await setUp();
    const [analyze] = await h.addBuckets(pipelineId, ["Analyze"]);
    const proposals = h.proposer.requests.length;

    const res = await copy(pipelineId, { name: "Fixes", repoBindingId });

    expect(res.status).toBe(201);
    const copied = await pipelineNamed("Fixes");
    expect(copied.repoBindingId).toBe(repoBindingId);
    expect(copied.buckets[0].review).toBeNull();
    expect(copied.buckets[0].allowlist).toEqual((await pipelineNamed("Features")).buckets.find((b: any) => b.id === analyze).allowlist);
    expect(h.proposer.requests).toHaveLength(proposals);
  });

  test("copies a Pipeline of Prompt Buckets onto another project, each with a Prompt awaiting review of a fresh proposal there", async () => {
    const { pipelineId } = await setUp();
    const [analyze] = await h.addBuckets(pipelineId, ["Analyze", "Implement"]);
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", "Bash(bun test)"] });
    await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Later", prompt: null, effort: "high" });
    const { repoBindingId, localPath } = await bindApi();
    h.proposer.hold();

    const res = await copy(pipelineId, { name: "Api features", repoBindingId });

    expect(res.status).toBe(201);
    const copied = await pipelineNamed("Api features");
    expect(copied).toMatchObject({ id: res.body.id, repoBindingId, project: "Api", repo: "api" });
    expect(copied.buckets.map((b: any) => [b.name, b.prompt, b.review])).toEqual([
      ["Analyze", "Analyze {workItem}.", { status: "proposing" }],
      ["Implement", "Implement {workItem}.", { status: "proposing" }],
      ["Later", null, null],
    ]);
    expect(copied.buckets[0].allowlist).toEqual(["Read", "Bash(bun test)"]);
    expect(copied.buckets[2]).toMatchObject({ effort: "high", allowlist: (await pipelineNamed("Features")).buckets[2].allowlist });
    const asked = [await h.proposer.nextProposal(), await h.proposer.nextProposal()];
    expect(asked.map(p => p.request).sort((a, b) => a.prompt.localeCompare(b.prompt))).toEqual([
      { prompt: "Analyze {workItem}.", cwd: localPath },
      { prompt: "Implement {workItem}.", cwd: localPath },
    ]);
    await expect(h.proposer.nextProposal(100)).rejects.toThrow();
    // The original's Buckets keep their reviews.
    expect((await pipelineNamed("Features")).buckets.map((b: any) => b.review)).toEqual([null, null, null]);
  });

  test("the review keeps the copied entries and adds Claude's proposals, and the Bucket accepts no Work Items until it's reviewed", async () => {
    const { pipelineId } = await setUp();
    h.ado.add({ id: 3, title: "Rate limits", type: "Task", state: "Active", project: "Api" });
    await h.post("/api/backlog/refresh");
    const [analyze] = await h.addBuckets(pipelineId, ["Analyze"]);
    await h.put(`/api/buckets/${analyze}/allowlist`, { patterns: ["Read", "Bash(bun test)"] });
    const { repoBindingId } = await bindApi();
    h.proposer.patterns = ["Bash(bun test)", "Edit", "Bash(rm -rf:*)"];

    const { id } = (await copy(pipelineId, { name: "Api features", repoBindingId })).body;

    const bucket = (await pipelineNamed("Api features")).buckets[0];
    const review = await h.proposal(bucket.id);
    expect(review.status).toBe("proposed");
    expect(review.entries).toContainEqual({ pattern: "Bash(bun test)", proposed: false });
    expect(review.entries).toContainEqual({ pattern: "Edit", proposed: true });
    expect(review.entries).toContainEqual({ pattern: "Bash(rm -rf:*)", proposed: true });
    expect(riskOf("Bash(rm -rf:*)")).not.toBeNull(); // so the review flags it, as for any proposal
    const item = (await h.get("/api/backlog")).body.workItems.find((w: { number: number }) => w.number === 3);
    expect((await h.put(`/api/work-items/${item.id}/placement`, { bucketId: bucket.id })).status).toBe(409);

    await h.review(bucket.id);

    expect((await pipelineNamed("Api features")).buckets[0]).toMatchObject({ review: null, allowlist: expect.arrayContaining(["Bash(bun test)", "Edit"]) });
    expect(id).toBe((await pipelineNamed("Api features")).id);
  });

  test("copies a Pipeline of Prompt Buckets onto a Repo Binding in the other Tracker", async () => {
    const { pipelineId } = await setUp();
    await h.addBuckets(pipelineId, ["Analyze"]);
    const { repoBindingId, localPath } = await bindGitHub();
    h.proposer.patterns = ["Edit"];

    const res = await copy(pipelineId, { name: "Web on GitHub", repoBindingId });

    expect(res.status).toBe(201);
    const copied = await pipelineNamed("Web on GitHub");
    expect(copied).toMatchObject({ tracker: "github", repoBindingId });
    expect(await h.proposal(copied.buckets[0].id)).toMatchObject({ status: "proposed", entries: expect.arrayContaining([{ pattern: "Edit", proposed: true }]) });
    expect(h.proposer.requests.at(-1)).toEqual({ prompt: "Analyze {workItem}.", cwd: localPath });
  });

  test("is refused onto a Repo Binding that doesn't exist, or without one", async () => {
    const { pipelineId } = await setUp();
    await h.addBuckets(pipelineId, ["Analyze"]);

    expect((await copy(pipelineId, { name: "Api features", repoBindingId: 999 })).status).toBe(404);
    expect((await copy(pipelineId, { name: "Api features", repoBindingId: "api" })).status).toBe(400);
    const unbound = await h.post(`/api/pipelines/${pipelineId}/copy`, { name: "Api features" });
    expect(unbound.status).toBe(400);
    expect(unbound.body.error).toBe("Choose a Repo Binding.");
    expect((await board()).pipelines.map((p: { name: string }) => p.name)).toEqual(["Features"]);
  });
});

/** Gives project Api a Scrum-like process, whose States differ from Web's. */
function scrumApi() {
  for (const type of ["User Story", "Feature", "Bug", "Task"]) {
    h.ado.setStates("Api", type, ["New", "Committed", "In Review", "Done"].map(name => ({ name, closed: name === "Done" })));
  }
}

describe("Mapping Status Bucket States when Copying a Pipeline", () => {
  test("lists a Repo Binding's project States before any Pipeline exists for it", async () => {
    await setUp();
    scrumApi();
    h.ado.setStates("Api", "Task", ["New", "Done"].map(name => ({ name, closed: name === "Done" })));
    const { repoBindingId } = await bindApi();

    const res = await h.get(`/api/repo-bindings/${repoBindingId}/states`);

    expect(res.status).toBe(200);
    expect(res.body.map((s: { name: string }) => s.name)).toEqual(["New", "Committed", "In Review", "Done"]);
    expect(res.body.find((s: { name: string }) => s.name === "Committed").warning).toBe(
      "Committed isn't a state of Task Work Items, so they can't move into this Bucket.",
    );
    expect((await h.get("/api/repo-bindings/999/states")).status).toBe(404);
    const github = await bindGitHub();
    expect((await h.get(`/api/repo-bindings/${github.repoBindingId}/states`)).body.map((s: { name: string }) => s.name)).toEqual([
      "Open",
      "Closed as completed",
      "Closed as not planned",
    ]);
  });

  test("copies onto another project, each Status Bucket setting the State picked for it, as that project spells it", async () => {
    const { pipelineId } = await setUp();
    const [, active, closed] = await h.addBuckets(pipelineId, ["Analyze", "=Active", "=Closed"]);
    scrumApi();
    const { repoBindingId } = await bindApi();

    const res = await copy(pipelineId, { name: "Api features", repoBindingId, states: { [active!]: "committed", [closed!]: "Done" } });

    expect(res.status).toBe(201);
    const copied = await pipelineNamed("Api features");
    expect(copied.buckets.map((b: any) => [b.name, b.kind, b.state ?? null])).toEqual([
      ["Analyze", "prompt", null],
      ["Active", "status", "Committed"],
      ["Closed", "status", "Done"],
    ]);
    expect((await pipelineNamed("Features")).buckets.map((b: any) => b.state ?? null)).toEqual([null, "Active", "Closed"]);
  });

  test("is refused, saying why, for a missing, extra or invalid State, making nothing", async () => {
    const { pipelineId } = await setUp();
    const [analyze, active, closed] = await h.addBuckets(pipelineId, ["Analyze", "=Active", "=Closed"]);
    scrumApi();
    const { repoBindingId } = await bindApi();
    const refusal = async (states: unknown) => {
      const res = await copy(pipelineId, { name: "Api features", repoBindingId, states });
      return [res.status, res.body.error];
    };

    expect(await refusal({ [active!]: "Committed" })).toEqual([400, "Pick a State for Closed."]);
    expect(await refusal(undefined)).toEqual([400, "Pick a State for Active and Closed."]);
    expect(await refusal({ [active!]: "Committed", [closed!]: "Done", [analyze!]: "Done" })).toEqual([400, "Analyze isn't a Status Bucket of Features."]);
    expect(await refusal({ [active!]: "Committed", [closed!]: "Done", 999: "Done" })).toEqual([400, "Bucket 999 isn't a Status Bucket of Features."]);
    expect(await refusal({ [active!]: "Committed", [closed!]: "Closed" })).toEqual([400, "Closed isn't a state in the Api project."]);
    expect(await refusal({ [active!]: "Committed", [closed!]: 3 })).toEqual([400, "Each Status Bucket's State must be text."]);
    expect(await refusal("Done")).toEqual([400, "Each Status Bucket's State must be text."]);
    expect((await board()).pipelines.map((p: { name: string }) => p.name)).toEqual(["Features"]);
  });

  test("is refused with the Tracker's error when the copy's States can't be read, unless the Pipeline has no Status Buckets", async () => {
    const { pipelineId } = await setUp();
    const [, closed] = await h.addBuckets(pipelineId, ["Analyze", "=Closed"]);
    const { pipelineId: promptsOnly } = { pipelineId: (await h.post("/api/pipelines", { name: "Prompts", repoBindingId: ownBinding })).body.id };
    await h.addBuckets(promptsOnly, ["Analyze"]);
    const { repoBindingId } = await bindApi();
    h.ado.failWith("Couldn't reach Azure DevOps: offline");

    const listed = await h.get(`/api/repo-bindings/${repoBindingId}/states`);
    expect(listed.status).toBe(502);
    expect(listed.body.error).toBe("Couldn't reach Azure DevOps: offline");
    const refused = await copy(pipelineId, { name: "Api features", repoBindingId, states: { [closed!]: "Closed" } });
    expect(refused.status).toBe(502);
    expect(refused.body.error).toBe("Couldn't reach Azure DevOps: offline");
    expect((await copy(promptsOnly, { name: "Api prompts", repoBindingId })).status).toBe(201);
    expect((await board()).pipelines.map((p: { name: string }) => p.name)).toEqual(["Features", "Prompts", "Api prompts"]);
  });

  test("copies from Azure DevOps onto GitHub, and back", async () => {
    const { pipelineId } = await setUp();
    const [, active, closed, removed] = await h.addBuckets(pipelineId, ["Analyze", "=Active", "=Closed", "=Removed"]);
    const { repoBindingId } = await bindGitHub();

    const onGitHub = await copy(pipelineId, {
      name: "Web on GitHub",
      repoBindingId,
      states: { [active!]: "open", [closed!]: "Closed as completed", [removed!]: "closed as NOT planned" },
    });

    expect(onGitHub.status).toBe(201);
    const github = await pipelineNamed("Web on GitHub");
    expect(github.buckets.slice(1).map((b: any) => b.state)).toEqual(["Open", "Closed as completed", "Closed as not planned"]);
    const [, open, completed, notPlanned] = github.buckets.map((b: { id: number }) => b.id);

    const back = await copy(github.id, { name: "Back on Web", states: { [open]: "Active", [completed]: "Closed", [notPlanned]: "Removed" } });

    expect(back.status).toBe(201);
    const states = (p: any) => p.buckets.map((b: any) => [b.name, b.state ?? null]);
    expect(states(await pipelineNamed("Back on Web"))).toEqual(states(await pipelineNamed("Features")));
  });
});
