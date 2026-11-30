import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

// Clean Up runs real git commands.
setDefaultTimeout(30_000);

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/** The GitHub repositories in Settings (octo/web and octo/api unless given), and ADO project Web. */
const configure = (repositories = ["octo/web", "octo/api"]) => h.configure(["Web"], { repositories });

/**
 * A Pipeline Analyze → Implement on a clone of octo/web, with issue #12 in Analyze after its Run failed, so it stays
 * there, and #13 in the Backlog. Claude is held, so every later Run waits for the test. Answers #12's board id.
 */
async function setUp() {
  h = await createHarness();
  scratch = createScratch();
  h.github.add({ repo: "octo/web", number: 12, title: "Login page" }, { repo: "octo/web", number: 13, title: "Logout" });
  await configure();
  await h.post("/api/backlog/refresh");
  const items = (await h.get("/api/backlog")).body.workItems as { id: number; number: number }[];
  const id = items.find(w => w.number === 12)!.id;
  const binding = await h.post("/api/repo-bindings", {
    tracker: "github",
    repo: "octo/web",
    localPath: scratch.clone("web", "git@github.com:octo/web.git"),
    baseBranch: "main",
    worktreeRoot: scratch.dir("worktrees"),
  });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const buckets = await h.addBuckets(pipelineId, ["Analyze", "Implement"]);
  h.claude.hold();
  await h.put(`/api/work-items/${id}/placement`, { bucketId: buckets[0] });
  (await h.claude.nextRun(10_000)).exit("Claude exited with code 1."); // a finished Run would move it on to Implement
  await h.settledRun(id, 10_000);
  return { id, buckets: buckets as [number, number] };
}

const placed = async () => (await h.get("/api/board")).body.pipelines[0].buckets.flatMap((b: { workItems: unknown[] }) => b.workItems);

describe("A GitHub Work Item in a Pipeline", () => {
  test("is marked out of scope when its issue is closed", async () => {
    const { id } = await setUp();
    h.github.update("octo/web", 12, { state: "closed" });

    expect((await h.post("/api/backlog/refresh")).status).toBe(200);

    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: true })]);
  });

  test("is marked out of scope when it's no longer assigned to me", async () => {
    const { id } = await setUp();
    h.github.update("octo/web", 12, { assignees: ["hubot"] });

    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: true })]);
  });

  test("is marked out of scope when its repository is removed from Settings", async () => {
    const { id } = await setUp();

    await configure(["octo/api"]);
    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: true })]);

    // A refresh lists the remaining repositories without it.
    await h.post("/api/backlog/refresh");
    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: true })]);
  });

  test("is marked out of scope when the last repository is removed from Settings, even though GitHub is then off", async () => {
    const { id } = await setUp();

    await configure([]);
    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: true })]);
  });

  test("is back in scope once its repository is in Settings again and GitHub lists it", async () => {
    const { id } = await setUp();
    await configure(["octo/api"]);

    await configure(["octo/api", "Octo/Web"]);
    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: false })]);
  });

  test("is back in scope once GitHub returns it again", async () => {
    const { id } = await setUp();
    h.github.update("octo/web", 12, { assignees: ["hubot"] });
    await h.post("/api/backlog/refresh");
    h.github.update("octo/web", 12, { assignees: [h.github.me], title: "Login page v2" });

    await h.post("/api/backlog/refresh");

    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: false, title: "Login page v2" })]);
  });

  test("is never marked out of scope by a GitHub listing that fails", async () => {
    const { id } = await setUp();
    h.github.update("octo/web", 12, { state: "closed" });
    h.github.failWith("GitHub is down.");

    const res = await h.post("/api/backlog/refresh");

    expect(res.status).toBe(200);
    expect(res.body.failures).toEqual([{ tracker: "github", error: "GitHub is down." }]);
    expect(await placed()).toEqual([expect.objectContaining({ id, outOfScope: false })]);
  });

  test("can't move to another Bucket once out of scope, so it changes nothing more in GitHub", async () => {
    const { id, buckets } = await setUp();
    h.github.update("octo/web", 12, { state: "closed" });
    await h.post("/api/backlog/refresh");

    const res = await h.put(`/api/work-items/${id}/placement`, { bucketId: buckets[1] });

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#12 is out of scope in GitHub, so it can't move. Clean it Up instead.");
    expect(h.claude.specs).toHaveLength(1);
  });

  test("can't run again once out of scope, so it posts nothing more to GitHub", async () => {
    const { id } = await setUp();
    h.github.update("octo/web", 12, { assignees: ["hubot"] });
    await h.post("/api/backlog/refresh");

    const res = await h.post(`/api/work-items/${id}/retry`);

    expect(res.status).toBe(409);
    expect(res.body.error).toBe("#12 is out of scope in GitHub, so it can't run again. Clean it Up instead.");
    expect(h.claude.specs).toHaveLength(1);
  });

  test("can be Cleaned Up once out of scope, and leaves the board", async () => {
    const { id } = await setUp();
    await configure(["octo/api"]);

    // Its branch was never pushed, so Clean Up deletes it only once confirmed.
    const confirmed = (await h.get(`/api/work-items/${id}/clean-up`)).body;
    const res = await h.post(`/api/work-items/${id}/clean-up`, confirmed);

    expect(res.status).toBe(200);
    expect(await placed()).toEqual([]);
    expect((await h.get("/api/backlog")).body.workItems).toEqual([]); // #13's repository is gone from Settings too
    expect((await h.get(`/api/work-items/${id}/runs`)).status).toBe(404);
  });

  test("leaves Backlog Work Items unmarked when its repository is removed from Settings", async () => {
    await setUp();
    h.github.add({ repo: "octo/api", number: 3, title: "Rate limits" });
    await h.post("/api/backlog/refresh");

    await configure(["octo/api"]);

    expect((await h.get("/api/backlog")).body.workItems).toEqual([expect.not.objectContaining({ outOfScope: expect.anything() })]);
  });
});
