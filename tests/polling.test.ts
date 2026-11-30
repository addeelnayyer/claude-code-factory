import { afterEach, describe, expect, test } from "bun:test";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

// A minute lasts this long, so a Poll Interval of 1 checks ADO every 10ms.
const MINUTE_MS = 10;

/**
 * Polling every minute (from the end of set-up, so no tick races it), with ADO project Web's repo web-app bound to a real clone, Work Item #1 in the Backlog without
 * the Ready Tag, and Lined Up for a Pipeline whose first Bucket sets Active.
 */
async function setUp() {
  h = await createHarness({ minuteMs: MINUTE_MS });
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add({ id: 1, title: "Login page", type: "User Story", state: "New", project: "Web" });
  await h.configure(["Web"], { pollInterval: 100 });
  await h.post("/api/backlog/refresh");
  const localPath = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot: scratch.dir("worktrees") });
  const pipeline = await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id });
  expect((await h.post(`/api/pipelines/${pipeline.body.id}/buckets`, { name: "Doing", state: "Active" })).status).toBe(201);
  expect((await h.lineUp([1], pipeline.body.id)).status).toBe(200);
  await h.configure(["Web"], { pollInterval: 1 });
}

/** How many times the board has asked ADO for the Work Items. */
const refreshes = () => h.ado.calls.filter(c => c.method === "listMyActiveWorkItems").length;
/** Waits until ADO has been asked for the Work Items `count` more times. */
const moreRefreshes = (count: number) => {
  const target = refreshes() + count;
  return pollUntil(1000, `ADO wasn't polled ${count} more times`, async () => (refreshes() >= target ? { value: true } : null));
};

describe("Polling ADO", () => {
  test("a Lined Up Work Item tagged Ready in ADO enters its Pipeline without any request", async () => {
    await setUp();
    h.ado.update(1, { tags: ["ready-for-agent"] });
    expect(await h.arrivesIn(1, "Doing", 1000)).toBe(true);
    expect(h.ado.stateWrites).toEqual([{ id: 1, state: "Active" }]);
  });

  test("a tick is skipped while a refresh is still under way, so the Work Item enters once", async () => {
    await setUp();
    const release = h.ado.holdListings();
    await moreRefreshes(1);
    const held = refreshes();
    await Bun.sleep(MINUTE_MS * 6);
    expect(refreshes()).toBe(held);

    h.ado.update(1, { tags: ["ready-for-agent"] });
    release();
    expect(await h.arrivesIn(1, "Doing", 1000)).toBe(true);
    await moreRefreshes(2);
    expect(h.ado.stateWrites).toEqual([{ id: 1, state: "Active" }]);
  });

  test("a tick that can't reach ADO changes nothing, and the next tick tries again", async () => {
    await setUp();
    const before = (await h.get("/api/backlog")).body;
    h.ado.failWith("TF400813: not authorized");
    h.ado.update(1, { tags: ["ready-for-agent"], title: "Sign-in page" });
    await moreRefreshes(3);
    expect((await h.get("/api/backlog")).body).toEqual(before);
    expect(h.ado.stateWrites).toEqual([]);

    h.ado.failWith(null);
    expect(await h.arrivesIn(1, "Doing", 1000)).toBe(true);
  });

  test("changing the Poll Interval restarts the timer with the new interval", async () => {
    await setUp();
    expect((await h.configure(["Web"], { pollInterval: 100 })).status).toBe(200);
    const after = refreshes();
    await Bun.sleep(MINUTE_MS * 10);
    expect(refreshes()).toBe(after);

    await h.configure(["Web"], { pollInterval: 1 });
    await moreRefreshes(2);
  });

  test("Refresh still checks ADO and runs intake straight away", async () => {
    await setUp();
    await h.configure(["Web"], { pollInterval: 100 });
    h.ado.update(1, { tags: ["ready-for-agent"] });
    expect((await h.post("/api/backlog/refresh")).status).toBe(200);
    expect(await h.bucketOf(1)).toBe("Doing");
  });
});
