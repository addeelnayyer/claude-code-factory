import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/** ADO has projects Web (repo web-app) and Api (repo api), each with a Repo Binding, and Work Items in both. */
async function setUp(opts: { dbPath?: string } = {}) {
  h = await createHarness(opts);
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.addRepo("Api", "api");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
    { id: 3, title: "Rate limits", type: "Bug", state: "New", project: "Api" },
  );
  await h.configure(["Web", "Api"]);
  await h.post("/api/backlog/refresh");
  const web = await bind("Web", "web-app");
  const api = await bind("Api", "api");
  return { web, api };
}

async function bind(project: string, repo: string): Promise<number> {
  const localPath = scratch.clone(`${project}-${repo}-${crypto.randomUUID()}`, `https://dev.azure.com/contoso/${project}/_git/${repo}`);
  const res = await h.post("/api/repo-bindings", { project, repo, localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
  expect(res.status).toBe(201);
  return res.body.id;
}

const board = async () => (await h.get("/api/board")).body;
const backlogIds = async () => (await h.get("/api/backlog")).body.workItems.map((w: { id: number }) => w.id);
/**
 * Moves the Work Item and, when the move goes through, fails the Run it starts and waits for it to end, so the Work
 * Item stays in that Bucket instead of advancing on its own, as a finished Run would.
 */
async function move(workItemId: number, bucketId: number) {
  h.claude.hold();
  const res = await h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
  if (res.status === 200) {
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(workItemId);
  }
  return res;
}
/** Where each placed Work Item is, as "Pipeline › Bucket". */
const placements = async () =>
  Object.fromEntries(
    (await board()).pipelines.flatMap((p: any) =>
      p.buckets.flatMap((b: any) => b.workItems.map((w: { id: number }) => [w.id, `${p.name} › ${b.name}`])),
    ),
  );

/** A Pipeline on `repoBindingId` with Buckets of the given names, each with a reviewed Prompt unless its name ends in "?". */
async function pipeline(name: string, repoBindingId: number, buckets: string[]) {
  const { id } = (await h.post("/api/pipelines", { name, repoBindingId })).body;
  const ids: number[] = [];
  for (const b of buckets) {
    const prompt = b.endsWith("?") ? undefined : `${b} {workItem}.`;
    ids.push((await h.post(`/api/pipelines/${id}/buckets`, { name: b.replace(/\?$/, ""), prompt })).body.id);
    if (prompt) await h.review(ids.at(-1)!);
  }
  return { id, buckets: ids };
}

describe("Pipelines", () => {
  test("several can be created, each tied to one Repo Binding", async () => {
    const { web, api } = await setUp();

    const first = await h.post("/api/pipelines", { name: "Features", repoBindingId: web });
    const second = await h.post("/api/pipelines", { name: "Bugs", repoBindingId: api });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect((await board()).pipelines).toEqual([
      { id: first.body.id, name: "Features", repoBindingId: web, tracker: "ado", project: "Web", repo: "web-app", baseBranch: "main", buckets: [] },
      { id: second.body.id, name: "Bugs", repoBindingId: api, tracker: "ado", project: "Api", repo: "api", baseBranch: "main", buckets: [] },
    ]);
  });

  test("creating one is rejected without a name or an existing Repo Binding", async () => {
    const { web } = await setUp();
    expect((await h.post("/api/pipelines", { name: " ", repoBindingId: web })).body.error).toMatch(/Enter a name/);
    expect((await h.post("/api/pipelines", { name: "X", repoBindingId: 999 })).status).toBe(404);
    expect((await board()).pipelines).toEqual([]);
  });
});

test("a Repo Binding can't be deleted while a Pipeline uses it", async () => {
  const { web } = await setUp();
  await pipeline("Features", web, []);
  const res = await h.del(`/api/repo-bindings/${web}`);
  expect(res.status).toBe(409);
  expect(res.body.error).toBe("The Pipeline Features uses this Repo Binding. Delete the Pipeline first.");
  expect((await h.get("/api/repo-bindings")).body).toHaveLength(2);
});

test("a Repo Binding used by a Pipeline can't move to another ADO project", async () => {
  const { web } = await setUp();
  await pipeline("Features", web, []);
  const [binding] = (await h.get("/api/repo-bindings")).body.filter((b: { id: number }) => b.id === web);
  h.ado.addRepo("Api", "web-app");

  const res = await h.put(`/api/repo-bindings/${web}`, { ...binding, project: "Api" });

  expect(res.status).toBe(409);
  expect(res.body.error).toBe("The Pipeline Features works in Web in Azure DevOps, so this Repo Binding must stay there.");
  expect((await h.put(`/api/repo-bindings/${web}`, { ...binding, baseBranch: "main" })).status).toBe(200);
});

test("a Pipeline can be deleted only when it holds no Work Items", async () => {
  const { web } = await setUp();
  const features = await pipeline("Features", web, ["Analyze"]);
  const chores = await pipeline("Chores", web, ["Do"]);
  await move(1, features.buckets[0]!);

  const blocked = await h.del(`/api/pipelines/${features.id}`);
  expect(blocked.status).toBe(409);
  expect(blocked.body.error).toBe("Features holds 1 Work Item. Only an empty Pipeline can be deleted.");
  expect((await h.del(`/api/pipelines/${chores.id}`)).status).toBe(204);
  expect((await h.del(`/api/pipelines/${chores.id}`)).status).toBe(404);
  expect((await board()).pipelines.map((p: { name: string }) => p.name)).toEqual(["Features"]);
});

describe("Buckets", () => {
  test("are added in order, and can be renamed and have their Prompt edited", async () => {
    const { web } = await setUp();
    const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: web })).body;

    const analyze = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}." });
    const implement = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Implement" });
    expect(analyze.status).toBe(201);
    expect(implement.status).toBe(201);

    expect((await h.put(`/api/buckets/${implement.body.id}`, { name: "Build", prompt: "Build {workItem}, test it." })).status).toBe(200);
    expect((await h.put(`/api/buckets/${analyze.body.id}`, { name: "Plan", prompt: "Plan {workItem}." })).status).toBe(200);

    const review = { status: "proposed", entries: expect.any(Array) };
    const options = { model: null, effort: null, postResult: false };
    expect([await h.proposal(analyze.body.id), await h.proposal(implement.body.id)]).toEqual([review, review]);
    expect((await board()).pipelines[0].buckets).toEqual([
      { id: analyze.body.id, name: "Plan", kind: "prompt", prompt: "Plan {workItem}.", allowlist: expect.any(Array), review, ...options, workItems: [] },
      { id: implement.body.id, name: "Build", kind: "prompt", prompt: "Build {workItem}, test it.", allowlist: expect.any(Array), review, ...options, workItems: [] },
    ]);
  });

  test("a Bucket added without a Prompt, or with a blank one, has none", async () => {
    const { web } = await setUp();
    const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: web })).body;
    await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze" });
    await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Review", prompt: "  " });
    expect((await board()).pipelines[0].buckets.map((b: { prompt: unknown }) => b.prompt)).toEqual([null, null]);
  });

  test("saving a Prompt with any token other than {workItem} is rejected", async () => {
    const { web } = await setUp();
    const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: web })).body;

    const added = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {story}." });
    expect(added.status).toBe(400);
    expect(added.body.error).toBe("{story} isn't a Prompt Token. The only one is {workItem}.");

    const { id } = (await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}." })).body;
    const edited = await h.put(`/api/buckets/${id}`, { name: "Analyze", prompt: "Analyze {workItem} on {branch}." });
    expect(edited.status).toBe(400);
    expect((await board()).pipelines[0].buckets[0].prompt).toBe("Analyze {workItem}.");
  });

  test("an empty Bucket can be moved to another position or deleted", async () => {
    const { web } = await setUp();
    const { buckets: [a, b, c] } = await pipeline("Features", web, ["A", "B", "C"]);
    const names = async () => (await board()).pipelines[0].buckets.map((x: { name: string }) => x.name);

    expect((await h.put(`/api/buckets/${c}/position`, { position: 0 })).status).toBe(200);
    expect(await names()).toEqual(["C", "A", "B"]);
    expect((await h.put(`/api/buckets/${c}/position`, { position: 2 })).status).toBe(200);
    expect(await names()).toEqual(["A", "B", "C"]);
    expect((await h.put(`/api/buckets/${a}/position`, { position: 1 })).status).toBe(200);
    expect(await names()).toEqual(["B", "A", "C"]);

    expect((await h.del(`/api/buckets/${a}`)).status).toBe(204);
    expect(await names()).toEqual(["B", "C"]);
    expect((await h.put(`/api/buckets/${b}/position`, { position: 5 })).status).toBe(400);
    expect((await h.put(`/api/buckets/${b}/position`, { position: -1 })).status).toBe(400);
  });

  test("a Bucket holding Work Items can't be moved or deleted, but can be renamed and have its Prompt edited", async () => {
    const { web } = await setUp();
    const { buckets: [analyze, implement] } = await pipeline("Features", web, ["Analyze", "Implement"]);
    await move(1, analyze!);

    const moved = await h.put(`/api/buckets/${analyze}/position`, { position: 1 });
    expect(moved.status).toBe(409);
    expect(moved.body.error).toBe("Analyze holds 1 Work Item. Only an empty Bucket can be moved or deleted.");
    const deleted = await h.del(`/api/buckets/${analyze}`);
    expect(deleted.status).toBe(409);
    expect(deleted.body.error).toBe("Analyze holds 1 Work Item. Only an empty Bucket can be moved or deleted.");

    expect((await h.put(`/api/buckets/${analyze}`, { name: "Plan", prompt: "Plan {workItem}." })).status).toBe(200);
    expect((await h.put(`/api/buckets/${implement}/position`, { position: 0 })).status).toBe(200);
    expect(await placements()).toEqual({ 1: "Features › Plan" });
  });

  test("adding to or editing something that doesn't exist is a 404", async () => {
    await setUp();
    expect((await h.post("/api/pipelines/999/buckets", { name: "Analyze" })).status).toBe(404);
    expect((await h.put("/api/buckets/999", { name: "Analyze" })).status).toBe(404);
    expect((await h.put("/api/buckets/999/position", { position: 0 })).status).toBe(404);
    expect((await h.del("/api/buckets/999")).status).toBe(404);
  });
});

describe("Moving Work Items", () => {
  test("a Work Item enters a Pipeline's first Bucket from the Backlog, then moves forward one Bucket at a time", async () => {
    const { web } = await setUp();
    const { buckets: [analyze, implement, review] } = await pipeline("Features", web, ["Analyze", "Implement", "Review"]);

    expect((await move(1, analyze!)).status).toBe(200);
    expect(await placements()).toEqual({ 1: "Features › Analyze" });
    expect(await backlogIds()).toEqual([2, 3]);

    expect((await move(1, implement!)).status).toBe(200);
    expect((await move(1, review!)).status).toBe(200);
    expect(await placements()).toEqual({ 1: "Features › Review" });
  });

  test("tells connected clients the board changed", async () => {
    const { web } = await setUp();
    const { buckets: [analyze] } = await pipeline("Features", web, ["Analyze"]);
    const events = await h.events();

    await move(1, analyze!);

    expect((await events.next("board.changed")).event).toBe("board.changed");
    events.close();
  });

  describe("is blocked, with the reason", () => {
    async function expectBlocked(workItemId: number, bucketId: number, reason: string) {
      const before = await placements();
      const res = await move(workItemId, bucketId);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(reason);
      expect(await placements()).toEqual(before);
    }

    test("for a Work Item from a different ADO project than the Pipeline's", async () => {
      const { web } = await setUp();
      const { buckets: [analyze] } = await pipeline("Features", web, ["Analyze"]);
      await expectBlocked(3, analyze!, "#3 is in the Api project, but Features works in Web.");
    });

    test("for a Work Item that's already in another Pipeline", async () => {
      const { web } = await setUp();
      const features = await pipeline("Features", web, ["Analyze", "Implement"]);
      const chores = await pipeline("Chores", web, ["Do"]);
      await move(1, features.buckets[0]!);
      await expectBlocked(1, chores.buckets[0]!, "#1 is already in Features. A Work Item can be in only one Pipeline.");
    });

    test("for a move to a Bucket that isn't next", async () => {
      const { web } = await setUp();
      const { buckets: [analyze, implement, review] } = await pipeline("Features", web, ["Analyze", "Implement", "Review"]);
      await expectBlocked(1, implement!, "Work Items enter Features at its first Bucket, Analyze.");
      await move(1, analyze!);
      await expectBlocked(1, review!, "#1 can only move to the next Bucket, Implement.");
      await move(1, implement!);
      await expectBlocked(1, analyze!, "#1 can only move to the next Bucket, Review.");
    });

    test("for a move to a Bucket without a Prompt, until its Prompt is saved", async () => {
      const { web } = await setUp();
      const { buckets: [analyze] } = await pipeline("Features", web, ["Analyze?"]);
      await expectBlocked(1, analyze!, "Analyze has no Prompt yet. Write one to enable it.");

      await h.put(`/api/buckets/${analyze}`, { name: "Analyze", prompt: "Analyze {workItem}." });
      await h.review(analyze!);
      expect((await move(1, analyze!)).status).toBe(200);
    });
  });

  test("moving a Work Item or to a Bucket that doesn't exist is a 404", async () => {
    const { web } = await setUp();
    const { buckets: [analyze] } = await pipeline("Features", web, ["Analyze"]);
    expect((await move(999, analyze!)).status).toBe(404);
    expect((await move(1, 999)).status).toBe(404);
    expect((await h.put("/api/work-items/1/placement", { bucketId: "x" })).status).toBe(400);
  });
});

describe("Placements", () => {
  test("persist across restarts", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const { web } = await setUp({ dbPath });
    const { buckets: [analyze] } = await pipeline("Features", web, ["Analyze", "Implement"]);
    await move(1, analyze!);
    const before = await board();
    await h.close();

    h = await createHarness({ dbPath });

    expect(await board()).toEqual(before);
    expect(await placements()).toEqual({ 1: "Features › Analyze" });
    expect(await backlogIds()).toEqual([2, 3]);
  });

  test("a Work Item stays in its Pipeline when a refresh updates it, or no longer finds it in ADO", async () => {
    const { web } = await setUp();
    const { buckets: [analyze] } = await pipeline("Features", web, ["Analyze"]);
    await move(1, analyze!);
    await move(2, analyze!);

    h.ado.update(1, { title: "Login page v2" });
    h.ado.update(2, { state: "Closed" });
    expect((await h.post("/api/backlog/refresh")).status).toBe(200);

    const items = (await board()).pipelines[0].buckets[0].workItems;
    expect(items.map((w: { id: number; title: string }) => [w.id, w.title])).toEqual([[1, "Login page v2"], [2, "Logout"]]);
    expect(await backlogIds()).toEqual([3]);
  });

  test("a Work Item stays in its Pipeline when Settings no longer cover its project", async () => {
    const { web } = await setUp();
    const { buckets: [analyze] } = await pipeline("Features", web, ["Analyze"]);
    await move(1, analyze!);

    await h.configure(["Api"]);
    expect(await placements()).toEqual({ 1: "Features › Analyze" });
    await h.configure(["Api"], { organization: "fabrikam" });
    expect(await placements()).toEqual({ 1: "Features › Analyze" });
    expect(await backlogIds()).toEqual([]);
  });
});
