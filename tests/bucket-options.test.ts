import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { FakeModelSource, MODELS } from "./support/fake-models.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

const dbPath = () => join(scratch.root, "app.sqlite");

/** Restarts a board set up to `persist` on the same database, with Claude Code now offering what `models` does. */
async function restart(models: FakeModelSource) {
  await h.close();
  h = await createHarness({ dbPath: dbPath(), models });
}

/** ADO project Web with repo web-app bound to a real clone, a Pipeline Features, and Work Item 1 in the Backlog. */
async function setUp({ models, persist = false }: { models?: FakeModelSource; persist?: boolean } = {}) {
  scratch = createScratch();
  h = await createHarness({ models, dbPath: persist ? dbPath() : undefined });
  h.ado.addRepo("Web", "web-app");
  h.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", {
    project: "Web",
    repo: "web-app",
    localPath: clone,
    baseBranch: "main",
    worktreeRoot: join(scratch.root, "worktrees"),
  });
  return (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body.id as number;
}

/** Adds a reviewed Prompt Bucket with `options` to the Pipeline, and returns its ID. */
async function addPromptBucket(pipelineId: number, options: Record<string, unknown> = {}) {
  const res = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}.", ...options });
  expect(res.status).toBe(201);
  await h.review(res.body.id);
  return res.body.id as number;
}

const bucketOf = async (id: number) => (await h.get("/api/board")).body.pipelines[0].buckets.find((b: { id: number }) => b.id === id);
const move = (bucketId: number) => h.put("/api/work-items/1/placement", { bucketId });

describe("A Prompt Bucket's model and effort", () => {
  test("are passed to its Runs", async () => {
    const bucketId = await addPromptBucket(await setUp(), { model: "opus", effort: "high" });

    await move(bucketId);
    await h.settledRun(1);

    expect(h.claude.specs[0]).toMatchObject({ model: "opus", effort: "high" });
    expect(await bucketOf(bucketId)).toMatchObject({ model: "opus", effort: "high", postResult: false });
  });

  test("are unset by default, so Runs use Claude Code's own default", async () => {
    const bucketId = await addPromptBucket(await setUp());

    await move(bucketId);
    await h.settledRun(1);

    expect(h.claude.specs[0]!.model).toBeNull();
    expect(h.claude.specs[0]!.effort).toBeNull();
    expect(await bucketOf(bucketId)).toMatchObject({ model: null, effort: null, postResult: false });
  });

  test("can be changed without asking for another Allowlist review; the next Run uses them", async () => {
    const pipelineId = await setUp();
    const bucketId = await addPromptBucket(pipelineId, { model: "opus" });

    const res = await h.put(`/api/buckets/${bucketId}`, { name: "Analyze", prompt: "Analyze {workItem}.", model: "sonnet", effort: "low" });

    expect(res.status).toBe(200);
    expect((await bucketOf(bucketId)).review).toBeNull();
    await move(bucketId);
    await h.settledRun(1);
    expect(h.claude.specs[0]).toMatchObject({ model: "sonnet", effort: "low" });
  });

  test("a blank model is no model", async () => {
    const pipelineId = await setUp();
    const res = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: null, model: "  " });
    expect(res.status).toBe(201);
    expect((await bucketOf(res.body.id)).model).toBeNull();
  });

  test("an unknown effort is refused", async () => {
    const pipelineId = await setUp();

    const res = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: null, effort: "extreme" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("The effort must be low, medium, high, xhigh or max.");
  });

  test("a Status Bucket can't have them, since it runs nothing", async () => {
    const pipelineId = await setUp();

    const res = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Done", state: "Closed", model: "opus" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("A Status Bucket runs no Prompt, so it has no model, effort or result to post.");
  });
});

describe("A Prompt Bucket that posts its Runs' results", () => {
  test("posts the result of each finished Run as a comment on the Work Item in ADO", async () => {
    const bucketId = await addPromptBucket(await setUp(), { postResult: true });
    h.claude.hold();

    await move(bucketId);
    (await h.claude.nextRun()).succeed({ result: "Found **two** gaps in the spec." });
    const run = await h.settledRun(1);

    const comments = await pollUntil(1000, "no comment posted", async () => (h.ado.comments.length ? { value: h.ado.comments } : null));
    expect(comments).toEqual([
      { organization: "contoso", project: "Web", workItemId: 1, markdown: "**Claude Code · Features › Analyze**\n\nFound **two** gaps in the spec." },
    ]);
    const posted = await pollUntil(1000, "comment not recorded", async () => {
      const [r] = (await h.get(`/api/work-items/1/runs`)).body.runs;
      return r.commentPostedAt ? { value: r } : null;
    });
    expect(posted).toMatchObject({ id: run.id, commentError: null });
  });

  test("doesn't post when the Run fails", async () => {
    const bucketId = await addPromptBucket(await setUp(), { postResult: true });
    h.claude.hold();

    await move(bucketId);
    (await h.claude.nextRun()).exit("Claude crashed");
    expect((await h.settledRun(1)).status).toBe("failed");

    await Bun.sleep(20);
    expect(h.ado.comments).toEqual([]);
  });

  test("records why ADO refused the comment, and the Run stays finished", async () => {
    const bucketId = await addPromptBucket(await setUp(), { postResult: true });
    h.ado.failCommentWith("TF401232: Work item 1 does not exist, or you do not have permissions to read it.");

    await move(bucketId);
    expect((await h.settledRun(1)).status).toBe("finished");

    const run = await pollUntil(1000, "comment failure not recorded", async () => {
      const [r] = (await h.get(`/api/work-items/1/runs`)).body.runs;
      return r.commentError ? { value: r } : null;
    });
    expect(run).toMatchObject({
      status: "finished",
      commentPostedAt: null,
      commentError: "Couldn't post the result to Azure DevOps: TF401232: Work item 1 does not exist, or you do not have permissions to read it.",
    });
  });

  test("doesn't post by default", async () => {
    const bucketId = await addPromptBucket(await setUp());

    await move(bucketId);
    await h.settledRun(1);

    await Bun.sleep(20);
    expect(h.ado.comments).toEqual([]);
    expect((await h.get(`/api/work-items/1/runs`)).body.runs[0]).toMatchObject({ commentPostedAt: null, commentError: null });
  });
});

describe("The models a Prompt Bucket can pick", () => {
  test("are the ones this Instance's Claude Code offers, in its order, with its default as no model", async () => {
    await setUp();

    const res = await h.get("/api/models");

    expect(res.status).toBe(200);
    expect(res.body.models).toEqual(MODELS);
  });

  test("are asked for once when the board starts, not on every request", async () => {
    await setUp();

    await h.get("/api/models");
    await h.get("/api/models");

    expect(h.models.calls).toBe(1);
  });

  test("that couldn't be listed are asked for again the next time, until Claude Code answers", async () => {
    const models = new FakeModelSource();
    models.failure = "Claude Code isn't signed in.";
    await setUp({ models });

    const failed = await h.get("/api/models");
    models.failure = null;
    const listed = await h.get("/api/models");

    expect(failed.status).toBe(502);
    expect(failed.body.error).toBe("Couldn't load models from Claude Code: Claude Code isn't signed in.");
    expect(listed.status).toBe(200);
    expect(listed.body.models).toEqual(MODELS);
  });

  test("are the only ones a Bucket can be given", async () => {
    const pipelineId = await setUp();

    const res = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: null, model: "claude-opus-4-1" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("This Instance's Claude Code doesn't offer claude-opus-4-1.");
  });

  test("offer only the efforts the chosen model supports", async () => {
    const pipelineId = await setUp();
    const add = (options: Record<string, unknown>) => h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: null, ...options });

    const unsupported = await add({ model: "claude-sonnet-4-6", effort: "xhigh" });
    const none = await add({ model: "claude-haiku-4-5-20251001", effort: "low" });
    const supported = await add({ model: "claude-sonnet-4-6", effort: "max" });

    expect(unsupported.status).toBe(400);
    expect(unsupported.body.error).toBe("Sonnet 4.6 doesn't support xhigh effort.");
    expect(none.status).toBe(400);
    expect(none.body.error).toBe("Haiku 4.5 has no effort setting.");
    expect(supported.status).toBe(201);
  });

  test("check an effort with no model against Claude Code's default model", async () => {
    const models = new FakeModelSource();
    models.models = [{ ...MODELS[0]!, efforts: ["low", "high"] }, ...MODELS.slice(1)];
    const pipelineId = await setUp({ models });

    const res = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: null, effort: "max" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Default (recommended) doesn't support max effort.");
  });

  test("may no longer offer a Bucket's saved model, which it keeps unless the user picks another", async () => {
    const pipelineId = await setUp({ persist: true });
    const bucketId = await addPromptBucket(pipelineId, { model: "sonnet", effort: "high" });
    const models = new FakeModelSource();
    models.models = MODELS.filter(m => m.value !== "sonnet");
    await restart(models);

    const kept = await h.put(`/api/buckets/${bucketId}`, { name: "Analysis", prompt: "Analyze {workItem}.", model: "sonnet", effort: "xhigh" });
    const elsewhere = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Plan", prompt: null, model: "sonnet" });

    expect(kept.status).toBe(200);
    expect(await bucketOf(bucketId)).toMatchObject({ name: "Analysis", model: "sonnet", effort: "xhigh" });
    expect(elsewhere.status).toBe(400);
    await move(bucketId);
    await h.settledRun(1);
    expect(h.claude.specs[0]).toMatchObject({ model: "sonnet", effort: "xhigh" });
  });

  test("that can't be listed still let a Bucket keep its model or use the default, but not pick a new one", async () => {
    const pipelineId = await setUp({ persist: true });
    const bucketId = await addPromptBucket(pipelineId, { model: "sonnet" });
    const models = new FakeModelSource();
    models.failure = "Claude Code isn't signed in.";
    await restart(models);

    const kept = await h.put(`/api/buckets/${bucketId}`, { name: "Analyze", prompt: "Analyze {workItem}.", model: "sonnet", effort: "low" });
    const byDefault = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Plan", prompt: null, effort: "high" });
    const picked = await h.put(`/api/buckets/${bucketId}`, { name: "Analyze", prompt: "Analyze {workItem}.", model: "opus" });

    expect(kept.status).toBe(200);
    expect(byDefault.status).toBe(201);
    expect(picked.status).toBe(502);
    expect(picked.body.error).toBe(
      "Couldn't load models from Claude Code: Claude Code isn't signed in. Until it can, a Bucket can keep its model or use the default.",
    );
  });
});
