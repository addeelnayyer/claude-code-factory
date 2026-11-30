import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

const WEB_APP_URL = "https://contoso@dev.azure.com/contoso/Web/_git/web-app";

/** ADO has project Web with repo web-app, and there's a matching local clone plus a worktree root. */
async function setUp() {
  h = await createHarness();
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  await h.configure(["Web"]);
  const localPath = scratch.clone("web-app", WEB_APP_URL);
  const worktreeRoot = scratch.dir("worktrees");
  return { localPath, worktreeRoot, binding: { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot } };
}

describe("Repo Bindings", () => {
  test("can be created and are listed", async () => {
    const { binding } = await setUp();

    const res = await h.post("/api/repo-bindings", binding);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ id: expect.any(Number), tracker: "ado", ...binding });
    expect((await h.get("/api/repo-bindings")).body).toEqual([res.body]);
  });

  test("can be edited", async () => {
    const { binding } = await setUp();
    const { id } = (await h.post("/api/repo-bindings", binding)).body;
    scratch.git(binding.localPath, "branch", "develop");
    const otherRoot = scratch.dir("elsewhere");

    const res = await h.put(`/api/repo-bindings/${id}`, { ...binding, baseBranch: "develop", worktreeRoot: otherRoot });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, tracker: "ado", ...binding, baseBranch: "develop", worktreeRoot: otherRoot });
    expect((await h.get("/api/repo-bindings")).body).toEqual([res.body]);
  });

  test("can be deleted", async () => {
    const { binding } = await setUp();
    const { id } = (await h.post("/api/repo-bindings", binding)).body;

    expect((await h.del(`/api/repo-bindings/${id}`)).status).toBe(204);
    expect((await h.get("/api/repo-bindings")).body).toEqual([]);
  });

  test("editing or deleting one that doesn't exist is a 404", async () => {
    const { binding } = await setUp();
    expect((await h.put("/api/repo-bindings/999", binding)).status).toBe(404);
    expect((await h.del("/api/repo-bindings/999")).status).toBe(404);
  });

  describe("saving is rejected with a clear reason", () => {
    async function expectRejected(body: unknown, reason: RegExp) {
      const res = await h.post("/api/repo-bindings", body);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(reason);
      expect((await h.get("/api/repo-bindings")).body).toEqual([]);
    }

    test("when the local path isn't a git clone", async () => {
      const { binding } = await setUp();
      await expectRejected({ ...binding, localPath: scratch.dir("not-a-repo") }, /isn't a git clone/);
      await expectRejected({ ...binding, localPath: `${scratch.root}/missing` }, /doesn't exist/);
      await expectRejected({ ...binding, localPath: scratch.dir("web-app/src") }, /isn't a git clone/);
    });

    test("when a field is missing or a path isn't absolute", async () => {
      const { binding } = await setUp();
      await expectRejected({ ...binding, baseBranch: " " }, /Enter a base branch/);
      await expectRejected({ ...binding, project: undefined }, /Enter an Azure DevOps project/);
      await expectRejected({ ...binding, localPath: "web-app" }, /web-app isn't an absolute path/);
      await expectRejected({ ...binding, worktreeRoot: "./trees" }, /isn't an absolute path/);
    });

    test("when the clone's remote isn't that ADO repo", async () => {
      const { binding } = await setUp();
      h.ado.addRepo("Web", "other-app");
      await expectRejected({ ...binding, repo: "other-app" }, /isn't a clone of other-app/);
      await expectRejected({ ...binding, localPath: scratch.clone("no-remote", null) }, /isn't a clone of web-app/);
      await expectRejected(
        { ...binding, localPath: scratch.clone("github", "https://github.com/contoso/web-app.git") },
        /isn't a clone of web-app/,
      );
      await expectRejected(
        { ...binding, localPath: scratch.clone("bad-escape", "https://dev.azure.com/contoso/Web/_git/web-app%") },
        /isn't a clone of web-app/,
      );
    });

    test("when the base branch doesn't exist", async () => {
      const { binding } = await setUp();
      await expectRejected({ ...binding, baseBranch: "develop" }, /no branch called develop/);
      scratch.git(binding.localPath, "update-ref", "refs/remotes/origin/main", "HEAD");
      scratch.git(binding.localPath, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
      await expectRejected({ ...binding, baseBranch: "HEAD" }, /no branch called HEAD/);
    });

    test("when the worktree root isn't writable", async () => {
      const { binding } = await setUp();
      const readOnly = scratch.dir("read-only");
      chmodSync(readOnly, 0o555);
      const file = join(scratch.root, "a-file");
      writeFileSync(file, "");

      await expectRejected({ ...binding, worktreeRoot: readOnly }, /isn't writable/);
      await expectRejected({ ...binding, worktreeRoot: join(readOnly, "new") }, /isn't writable/);
      await expectRejected({ ...binding, worktreeRoot: file }, /isn't a folder/);
    });

    test("when the repo isn't in that ADO project", async () => {
      const { binding } = await setUp();
      await expectRejected({ ...binding, repo: "nope" }, /no repo called nope in Web/);
    });
  });

  test("a body that isn't JSON is a 400", async () => {
    await setUp();
    const res = await h.request("POST", "/api/repo-bindings", "{nope", { raw: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeString();
  });

  test("saving before an organization is configured is refused with a reason", async () => {
    const { binding } = await setUp();
    await h.close();
    h = await createHarness();
    h.ado.addRepo("Web", "web-app");

    for (const res of [await h.post("/api/repo-bindings", binding), await h.get("/api/ado/repos?project=Web")]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toContain("organization");
    }
  });

  test("when ADO fails, saving reports ADO's message and saves nothing", async () => {
    const { binding } = await setUp();
    h.ado.failWith("TF400813: not authorized");

    const res = await h.post("/api/repo-bindings", binding);

    expect(res.status).toBe(502);
    expect(res.body.error).toContain("TF400813");
    h.ado.failWith(null);
    expect((await h.get("/api/repo-bindings")).body).toEqual([]);
  });

  test("ADO's repos in a project can be listed to choose from", async () => {
    await setUp();
    h.ado.addRepo("Web", "web-api");
    h.ado.addRepo("Api", "elsewhere");

    const res = await h.get("/api/ado/repos?project=Web");

    expect(res.status).toBe(200);
    expect(res.body.map((r: { name: string }) => r.name)).toEqual(["web-api", "web-app"]);
  });

  test("one ADO project can have several, one per repo", async () => {
    const { binding } = await setUp();
    h.ado.addRepo("Web", "web-api");
    const api = { ...binding, repo: "web-api", localPath: scratch.clone("web-api", "https://dev.azure.com/contoso/Web/_git/web-api") };

    expect((await h.post("/api/repo-bindings", binding)).status).toBe(201);
    expect((await h.post("/api/repo-bindings", api)).status).toBe(201);
    expect((await h.get("/api/repo-bindings")).body.map((b: { repo: string }) => b.repo)).toEqual(["web-api", "web-app"]);

    const dup = await h.post("/api/repo-bindings", { ...binding, localPath: scratch.clone("web-app-2", WEB_APP_URL) });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/web-app already has a Repo Binding/);

    const { id } = (await h.get("/api/repo-bindings")).body[0];
    const clash = await h.put(`/api/repo-bindings/${id}`, binding);
    expect(clash.status).toBe(409);
  });

  test("the worktree root may not exist yet, as long as it can be created", async () => {
    const { binding } = await setUp();
    const worktreeRoot = join(scratch.root, "not", "yet");
    expect((await h.post("/api/repo-bindings", { ...binding, worktreeRoot })).body.worktreeRoot).toBe(worktreeRoot);
  });

  test("the base branch may be a local or a remote-tracking branch", async () => {
    const { binding, localPath } = await setUp();
    scratch.git(localPath, "update-ref", "refs/remotes/origin/release", "HEAD");

    expect((await h.post("/api/repo-bindings", { ...binding, baseBranch: "release" })).status).toBe(201);
    expect((await h.put(`/api/repo-bindings/${(await h.get("/api/repo-bindings")).body[0].id}`, { ...binding, baseBranch: "origin/release" })).status).toBe(200);
  });

  test("the clone's remote may use any of ADO's URL forms, on any remote name", async () => {
    const { binding, localPath } = await setUp();
    scratch.git(localPath, "remote", "remove", "origin");
    scratch.git(localPath, "remote", "add", "upstream", WEB_APP_URL);
    const { id } = (await h.post("/api/repo-bindings", binding)).body;
    scratch.git(localPath, "remote", "remove", "upstream");
    scratch.git(localPath, "remote", "add", "origin", WEB_APP_URL);

    for (const url of [
      "https://dev.azure.com/contoso/Web/_git/web-app",
      "https://dev.azure.com/contoso/Web/_git/web-app.git",
      "https://dev.azure.com/Contoso/web/_git/Web-App/",
      "git@ssh.dev.azure.com:v3/contoso/Web/web-app",
      "ssh://git@ssh.dev.azure.com/v3/contoso/Web/web-app",
      "https://contoso.visualstudio.com/Web/_git/web-app",
      "https://contoso.visualstudio.com/DefaultCollection/Web/_git/web-app",
      "contoso@vs-ssh.visualstudio.com:v3/contoso/Web/web-app",
    ]) {
      scratch.git(localPath, "remote", "set-url", "origin", url);
      expect({ url, status: (await h.put(`/api/repo-bindings/${id}`, binding)).status }).toEqual({ url, status: 200 });
    }
  });
});
