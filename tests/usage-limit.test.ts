import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createScratch } from "./support/git-repo.ts";
import type { FakeRun } from "./support/fake-claude.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

/** ADO project Web with repo web-app bound to a real clone, a Pipeline with one Prompt Bucket, and a Work Item. */
async function setUp(opts: { dbPath?: string } = {}) {
  h = await createHarness(opts);
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add({ id: 1, title: "Login", type: "User Story", state: "Active", project: "Web" });
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", {
    project: "Web",
    repo: "web-app",
    localPath: clone,
    baseBranch: "main",
    worktreeRoot: join(scratch.root, "worktrees"),
  });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const bucketId = (await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Analyze", prompt: "Analyze {workItem}." })).body.id;
  await h.review(bucketId);
  h.claude.hold();
  await h.put("/api/work-items/1/placement", { bucketId });
  return h.claude.nextRun();
}

const info = (sevenDay: number, fiveHour: number, status = "allowed") => ({
  status,
  rateLimitType: "five_hour",
  overageStatus: "rejected",
  isUsingOverage: false,
  unifiedWindows: {
    five_hour: { utilization: fiveHour, resetsAt: 1_790_000_000 },
    seven_day: { utilization: sevenDay, resetsAt: 1_790_500_000 },
  },
});

const usageLimit = async () => (await h.get("/api/usage-limit")).body;

/** Has the Run report `reported`, resolving with the usage-limit.changed event's reading. */
async function report(run: FakeRun, reported: Record<string, unknown>) {
  const events = await h.events();
  run.reportUsageLimit(reported);
  const { data } = await events.next("usage-limit.changed");
  events.close();
  return data;
}

describe("The Usage Limit", () => {
  test("has no reading before any Run reports one", async () => {
    h = await createHarness();
    const res = await h.get("/api/usage-limit");
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  test("is set by a Run's rate_limit_event, with both windows, its status and when it was reported", async () => {
    const run = await setUp();
    const before = Date.now();
    const data = await report(run, info(0.5, 0.15));
    const reading = await usageLimit();
    expect(reading).toMatchObject({
      status: "allowed",
      isUsingOverage: false,
      sevenDay: { utilization: 0.5, resetsAt: 1_790_500_000 },
      fiveHour: { utilization: 0.15, resetsAt: 1_790_000_000 },
    });
    expect(Date.parse(reading.asOf)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(reading.asOf)).toBeLessThanOrEqual(Date.now());
    expect(data).toEqual(reading);
  });

  test("is replaced by a later reading, announcing each change", async () => {
    const run = await setUp();
    await report(run, info(0.5, 0.15));
    const data = await report(run, info(0.81, 1, "rejected"));
    expect(data).toMatchObject({ status: "rejected", sevenDay: { utilization: 0.81 }, fiveHour: { utilization: 1 } });
    expect(await usageLimit()).toEqual(data);
  });

  test("reports a window missing from the event as absent, not zero", async () => {
    const run = await setUp();
    const reported = info(0.5, 0.15);
    await report(run, { ...reported, unifiedWindows: { five_hour: reported.unifiedWindows.five_hour } });

    expect(await usageLimit()).toMatchObject({ sevenDay: null, fiveHour: { utilization: 0.15 } });
  });

  test("keeps its last reading across a restart", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const run = await setUp({ dbPath });
    const reading = await report(run, info(0.5, 0.15));
    run.succeed();
    await h.settledRun(1);
    await h.close();

    h = await createHarness({ dbPath });
    expect(await usageLimit()).toEqual(reading);
  });
});
