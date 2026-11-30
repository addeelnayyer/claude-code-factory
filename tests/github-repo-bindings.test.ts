import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

const WEB_URL = "git@github.com:octo/web.git";

/** GitHub repositories octo/web and octo/api in Settings (and ADO project Web), with a local clone of octo/web. */
async function setUp() {
  h = await createHarness();
  scratch = createScratch();
  await h.configure(["Web"], { repositories: ["Octo/Web", "octo/api"] });
  const localPath = scratch.clone("web", WEB_URL);
  const worktreeRoot = scratch.dir("worktrees");
  return { localPath, worktreeRoot, binding: { tracker: "github", repo: "octo/web", localPath, baseBranch: "main", worktreeRoot } };
}

type Listed = { id: number; tracker: string; number: number; project: string };
/** The Backlog Work Item with this Tracker, project and number. */
async function workItem(tracker: string, project: string, number: number) {
  const items = (await h.get("/api/backlog")).body.workItems as Listed[];
  const found = items.find(w => w.tracker === tracker && w.project.toLowerCase() === project.toLowerCase() && w.number === number);
  if (!found) throw new Error(`no ${tracker} ${project} #${number} in the Backlog`);
  return found.id;
}

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });

describe("GitHub Repo Bindings", () => {
  test("can be created for a configured repository, in Settings' spelling, and are listed", async () => {
    const { binding, localPath, worktreeRoot } = await setUp();

    const res = await h.post("/api/repo-bindings", binding);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(Number), tracker: "github", project: "Octo/Web", repo: "Octo/Web", localPath, baseBranch: "main", worktreeRoot });
    expect((await h.get("/api/repo-bindings")).body).toEqual([res.body]);
    // Settings say which repositories there are; saving them only checks the Tracker Connection.
    expect(h.github.calls.filter(c => c.method !== "checkConnection")).toEqual([]);
  });

  test("need no ADO organization", async () => {
    const { binding } = await setUp();
    await h.configure([], { organization: "", repositories: ["octo/web"] });

    expect((await h.post("/api/repo-bindings", binding)).status).toBe(201);
  });

  test("recognize the clone from any of GitHub's remote URL forms", async () => {
    const { binding, localPath } = await setUp();
    const { id } = (await h.post("/api/repo-bindings", binding)).body;

    for (const url of [
      "https://github.com/octo/web",
      "https://github.com/Octo/Web.git",
      "https://octocat@github.com/octo/web/",
      "git@github.com:octo/web",
      "ssh://git@github.com/octo/web.git",
    ]) {
      scratch.git(localPath, "remote", "set-url", "origin", url);
      expect({ url, status: (await h.put(`/api/repo-bindings/${id}`, binding)).status }).toEqual({ url, status: 200 });
    }
  });

  describe("saving is rejected with a clear reason", () => {
    async function expectRejected(body: unknown, reason: RegExp) {
      const res = await h.post("/api/repo-bindings", body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(reason);
      expect((await h.get("/api/repo-bindings")).body).toEqual([]);
    }

    test("when the repository isn't in Settings", async () => {
      const { binding } = await setUp();
      await expectRejected({ ...binding, repo: "octo/mobile" }, /octo\/mobile isn't one of the GitHub repositories in Settings/);
    });

    test("when the clone's remote isn't that repository", async () => {
      const { binding } = await setUp();
      await expectRejected({ ...binding, repo: "octo/api" }, /isn't a clone of octo\/api/);
      await expectRejected({ ...binding, localPath: scratch.clone("no-remote", null) }, /isn't a clone of Octo\/Web/);
      await expectRejected({ ...binding, localPath: scratch.clone("ado", "https://dev.azure.com/contoso/Web/_git/web") }, /isn't a clone of Octo\/Web/);
      await expectRejected({ ...binding, localPath: scratch.clone("fork", "https://github.com/someone/web.git") }, /isn't a clone of Octo\/Web/);
    });

    test("when a field is missing or the Tracker is unknown", async () => {
      const { binding } = await setUp();
      await expectRejected({ ...binding, repo: " " }, /Enter a GitHub repository/);
      await expectRejected({ ...binding, tracker: "gitlab" }, /isn't a Tracker/);
    });
  });

  test("one repository can have only one", async () => {
    const { binding } = await setUp();
    expect((await h.post("/api/repo-bindings", binding)).status).toBe(201);

    const dup = await h.post("/api/repo-bindings", { ...binding, repo: "OCTO/WEB", localPath: scratch.clone("web-2", WEB_URL) });

    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/Octo\/Web already has a Repo Binding/);
  });

  test("one used by a Pipeline can't be moved to another repository or Tracker", async () => {
    const { binding } = await setUp();
    const { id } = (await h.post("/api/repo-bindings", binding)).body;
    await h.post("/api/pipelines", { name: "Features", repoBindingId: id });
    h.ado.addRepo("Web", "web");

    const toApi = await h.put(`/api/repo-bindings/${id}`, { ...binding, repo: "octo/api", localPath: scratch.clone("api", "https://github.com/octo/api") });
    const toAdo = await h.put(`/api/repo-bindings/${id}`, {
      project: "Web", repo: "web", localPath: scratch.clone("ado-web", "https://dev.azure.com/contoso/Web/_git/web"), baseBranch: "main", worktreeRoot: binding.worktreeRoot,
    });

    for (const res of [toApi, toAdo]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/The Pipeline Features works in Octo\/Web in GitHub, so this Repo Binding must stay there/);
    }
  });
});

describe("A Pipeline on a GitHub Repo Binding", () => {
  /** A Pipeline Features on octo/web with the given Buckets, and issues in octo/web, octo/api and ADO in the Backlog. */
  async function pipeline(specs: string[]) {
    const { binding } = await setUp();
    h.github.add({ repo: "octo/web", number: 12, title: "Login page" }, { repo: "octo/api", number: 12, title: "Api twelve" });
    h.ado.add({ id: 12, title: "ADO twelve", type: "Task", state: "Active", project: "Web" });
    await h.post("/api/backlog/refresh");
    const { id: repoBindingId } = (await h.post("/api/repo-bindings", binding)).body;
    const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId })).body;
    return h.addBuckets(pipelineId, specs);
  }

  test("runs Claude on a GitHub Work Item dragged into its Prompt Bucket, with {workItem} as the issue's URL, and advances it", async () => {
    const [analyze] = await pipeline(["Analyze", "Implement"]);
    const id = await workItem("github", "octo/web", 12);

    expect((await move(id, analyze!)).status).toBe(200);

    await h.arrivesIn(id, "Implement");
    expect((await h.endedRuns(id, 2)).map(r => [r.bucketName, r.status])).toEqual([
      ["Analyze", "finished"],
      ["Implement", "finished"],
    ]);
    expect(h.claude.specs.map(s => s.prompt)).toEqual([
      "Analyze https://github.com/octo/web/issues/12.",
      "Implement https://github.com/octo/web/issues/12.",
    ]);
    // In the Work Item Folder for the GitHub issue, under the Repo Binding's worktree root.
    expect(h.claude.specs[0]!.cwd).toBe(join(scratch.root, "worktrees", "github-12", "repo"));
  });

  test("refuses a Work Item from another repository or from ADO, with the same number", async () => {
    const [analyze] = await pipeline(["Analyze"]);

    const fromApi = await move(await workItem("github", "octo/api", 12), analyze!);
    const fromAdo = await move(await workItem("ado", "Web", 12), analyze!);

    expect(fromApi.status).toBe(409);
    expect(fromApi.body.error).toBe("#12 is in octo/api, but Features works in Octo/Web.");
    expect(fromAdo.status).toBe(409);
    expect(fromAdo.body.error).toBe("#12 is in Azure DevOps, but Features works in GitHub.");
    expect(h.claude.specs).toEqual([]);
  });

  test("an ADO Pipeline refuses a GitHub Work Item", async () => {
    const { worktreeRoot } = await setUp();
    h.ado.addRepo("Web", "web-app");
    h.github.add({ repo: "octo/web", number: 3, title: "GitHub three" });
    await h.post("/api/backlog/refresh");
    const localPath = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
    const { id: repoBindingId } = (await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot })).body;
    const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Ado", repoBindingId })).body;
    const [analyze] = await h.addBuckets(pipelineId, ["Analyze"]);

    const res = await move(await workItem("github", "octo/web", 3), analyze!);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#3 is in GitHub, but Ado works in Azure DevOps.");
  });
});

describe("A Prompt Bucket on a GitHub Repo Binding that posts its Runs' results", () => {
  /** A Pipeline Features on octo/web with a reviewed Prompt Bucket Analyze that posts results, and issue #12 in the Backlog. */
  async function bucket() {
    const { binding } = await setUp();
    h.github.add({ repo: "octo/web", number: 12, title: "Login page" });
    await h.post("/api/backlog/refresh");
    const { id: repoBindingId } = (await h.post("/api/repo-bindings", binding)).body;
    const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId })).body;
    const res = await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}.", postResult: true });
    expect(res.status).toBe(201);
    await h.review(res.body.id);
    return { bucketId: res.body.id as number, id: await workItem("github", "octo/web", 12) };
  }

  /** The Work Item's only Run, once `done` says it has recorded its comment. */
  const runOnceRecorded = (id: number, done: (run: { commentPostedAt: string | null; commentError: string | null }) => boolean) =>
    pollUntil(1000, "comment not recorded", async () => {
      const [run] = (await h.get(`/api/work-items/${id}/runs`)).body.runs;
      return run && done(run) ? { value: run } : null;
    });

  test("posts the result of each finished Run as a Markdown comment on the issue", async () => {
    const { bucketId, id } = await bucket();
    h.claude.hold();

    await move(id, bucketId);
    (await h.claude.nextRun()).succeed({ result: "Found **two** gaps in the spec." });
    const run = await h.settledRun(id);

    const posted = await runOnceRecorded(id, r => r.commentPostedAt !== null);
    expect(posted).toMatchObject({ id: run.id, status: "finished", commentError: null });
    expect(h.github.comments).toEqual([
      { repo: "octo/web", number: 12, markdown: "**Claude Code · Features › Analyze**\n\nFound **two** gaps in the spec." },
    ]);
    expect(h.ado.comments).toEqual([]);
  });

  test("records why GitHub refused the comment, and the Run stays finished", async () => {
    const { bucketId, id } = await bucket();
    h.github.failCommentWith("Unable to create comment because issue is locked.");

    await move(id, bucketId);
    expect((await h.settledRun(id)).status).toBe("finished");

    expect(await runOnceRecorded(id, r => r.commentError !== null)).toMatchObject({
      status: "finished",
      commentPostedAt: null,
      commentError: "Couldn't post the result to GitHub: Unable to create comment because issue is locked.",
    });
    expect(h.github.comments).toEqual([]);
  });

  test("records it when GitHub can't be reached, and the Run stays finished", async () => {
    const { bucketId, id } = await bucket();
    h.claude.hold();

    await move(id, bucketId);
    const pending = await h.claude.nextRun();
    h.github.failWith("Couldn't reach GitHub: connection reset", "unreachable");
    pending.succeed({ result: "Done." });

    expect(await runOnceRecorded(id, r => r.commentError !== null)).toMatchObject({
      status: "finished",
      commentPostedAt: null,
      commentError: "Couldn't post the result to GitHub: Couldn't reach GitHub: connection reset",
    });
  });
});
