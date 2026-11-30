import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { signInCommand } from "../src/server/claude/sign-in.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let sse: Awaited<ReturnType<Harness["events"]>> | undefined;
let scratch: ReturnType<typeof createScratch> | undefined;
afterEach(async () => {
  sse?.close();
  sse = undefined;
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

const EXPIRED = "Failed to authenticate: OAuth session expired and could not be refreshed";
const INVALID = "Failed to authenticate. API Error: 401 OAuth access token is invalid.";
const SUBSCRIPTION = { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } };

/** ADO project Web with a bound clone, a Pipeline with one reviewed Bucket, Work Items 1 to 3 in the Backlog, and Runs held. */
async function setUp({ minuteMs }: { minuteMs?: number } = {}) {
  h = await createHarness({ minuteMs });
  scratch = createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
    { id: 3, title: "Password reset", type: "Bug", state: "Active", project: "Web" },
  );
  await h.configure(["Web"], { pollInterval: 1 });
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone("web-app", "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath: clone, baseBranch: "main", worktreeRoot: join(scratch.root, "worktrees") });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const [bucket] = await h.addBuckets(pipelineId, ["Analyze"]);
  h.claude.hold();
  return { bucket: bucket! };
}

const connection = async () => (await h.get("/api/claude-connection")).body;
const checkAgain = () => h.post("/api/claude-connection/check");
const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const latestRun = async (workItemId: number) => (await h.get(`/api/work-items/${workItemId}/runs`)).body.runs.at(-1);

/** Claude can't sign in: it reports `error` as a failed result, as Claude Code does, and exits unsuccessfully. */
async function failToSignIn(error = EXPIRED) {
  const run = await h.claude.nextRun();
  run.emit({ type: "result", subtype: "success", is_error: true, result: error, total_cost_usd: 0 });
  run.exit("Claude exited with code 1.");
}

/** No Run starts within `ms`. */
async function noRunStarts(ms = 100) {
  await expect(h.claude.nextRun(ms)).rejects.toThrow("no Run started");
}

describe("The Claude Connection", () => {
  test("is checked as soon as the server starts", async () => {
    h = await createHarness();
    const checked = await pollUntil(1000, "Claude wasn't checked on start", async () => {
      const c = await connection();
      return c.condition ? { value: c } : null;
    });
    expect(checked).toMatchObject({ condition: "connected", error: null, fixes: [] });
    expect(h.signIn.calls).toBe(1);
  });

  test("is Signed out when a Run fails to sign in, naming the command that signs in again", async () => {
    const { bucket } = await setUp();
    await move(1, bucket);
    await failToSignIn();

    expect((await h.settledRun(1)).status).toBe("failed");
    expect(await connection()).toMatchObject({ condition: "signed-out", error: EXPIRED, fixes: [signInCommand()] });
  });

  test("is Refused when Claude rejects the sign-in it has", async () => {
    const { bucket } = await setUp();
    await move(1, bucket);
    await failToSignIn(INVALID);

    await h.settledRun(1);
    expect(await connection()).toMatchObject({ condition: "refused", error: INVALID, fixes: [signInCommand()] });
  });

  test("stays Connected when a Run fails for any other reason", async () => {
    const { bucket } = await setUp();
    await move(1, bucket);
    const run = await h.claude.nextRun();
    run.emit({ type: "result", subtype: "error_max_turns", is_error: true, total_cost_usd: 0.3 });
    run.exit("Claude exited with code 1.");

    await h.settledRun(1);
    expect(await connection()).toMatchObject({ condition: "connected" });
  });

  test("holds new Runs while it isn't Connected, and starts them once Check again finds it Connected; the failed Run stays failed", async () => {
    const { bucket } = await setUp();
    await move(1, bucket);
    await failToSignIn();
    await h.settledRun(1);

    expect((await move(2, bucket)).status).toBe(200);
    await noRunStarts();
    expect(await latestRun(2)).toMatchObject({ status: "queued" });

    h.signIn.outcome = { condition: "signed-out", error: "Not logged in · Please run /login" };
    expect((await checkAgain()).body).toMatchObject({ condition: "signed-out", error: "Not logged in · Please run /login" });
    await noRunStarts();

    h.signIn.outcome = { condition: "connected" };
    expect((await checkAgain()).body).toMatchObject({ condition: "connected", error: null, fixes: [] });
    const run = await h.claude.nextRun();
    expect(run.spec.prompt).toContain("/_workitems/edit/2");
    expect(await latestRun(1)).toMatchObject({ status: "failed", summary: EXPIRED });
  });

  test("is checked every Poll Interval, which starts held Runs once it's Connected again", async () => {
    const { bucket } = await setUp({ minuteMs: 50 });
    h.signIn.outcome = { condition: "signed-out", error: "Not logged in · Please run /login" };
    await pollUntil(1000, "the Poll Interval didn't check Claude", async () => ((await connection()).condition === "signed-out" ? { value: true } : null));

    await move(1, bucket);
    await noRunStarts();

    h.signIn.outcome = { condition: "connected" };
    await h.claude.nextRun(1000);
    expect(await connection()).toMatchObject({ condition: "connected" });
  });

  test("raises a Sticky Notification once however many Runs fail to sign in, and closes it once Connected", async () => {
    const { bucket } = await setUp();
    expect((await h.post("/api/push/subscriptions", SUBSCRIPTION)).status).toBe(201);
    sse = await h.events();
    await move(1, bucket);
    await move(2, bucket);
    await failToSignIn();
    await failToSignIn();
    await h.settledRun(1);
    await h.settledRun(2);

    const pushes = (await h.nextPushes()).filter(p => p.options.tag === "claude");
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toEqual({
      title: "Claude Code",
      options: { tag: "claude", body: `Signed out: ${EXPIRED}`, requireInteraction: true, data: { url: "/" } },
    });

    await checkAgain();
    expect((await sse.next("notification.cleared")).data).toEqual({ tag: "claude" });
  });
});
