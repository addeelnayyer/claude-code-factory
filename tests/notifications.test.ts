import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { PushMessage } from "../src/server/push/sender.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
let sse: Awaited<ReturnType<Harness["events"]>> | undefined;
afterEach(async () => {
  sse?.close();
  sse = undefined;
  await h?.close();
  scratch?.cleanup();
});

const ORIGIN = "https://dev.azure.com/contoso/Web/_git/web-app";
const SUBSCRIPTION = { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } };

/**
 * ADO project Web with repo web-app bound to a real clone (with main pushed), a Pipeline Analyze → Implement → Done (a
 * Status Bucket), Work Items 1 and 2, and the browser subscribed to push, with the app open on the SSE stream.
 */
async function setUp({ dbPath, subscribed = true, instanceName }: { dbPath?: string; subscribed?: boolean; instanceName?: string } = {}) {
  h = await createHarness({ dbPath, instanceName });
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "Task", state: "Active", project: "Web" },
  );
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  const clone = scratch.clone(`web-app-${crypto.randomUUID()}`, ORIGIN);
  // origin really pushes, to a bare repo, so Clean Up finds main on a remote.
  scratch.git(clone, "config", `url.${scratch.bare(`remote-${crypto.randomUUID()}.git`)}.insteadOf`, ORIGIN);
  scratch.git(clone, "push", "--quiet", "origin", "main");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath: clone, baseBranch: "main", worktreeRoot: join(scratch.root, "worktrees") });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const buckets: number[] = [];
  for (const name of ["Analyze", "Implement"]) {
    buckets.push((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name, prompt: `${name} {workItem}.` })).body.id);
    await h.review(buckets.at(-1)!);
  }
  buckets.push((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Done", state: "Closed" })).body.id);
  if (subscribed) expect((await subscribe()).status).toBe(201);
  sse = await h.events();
  return buckets as [number, number, number];
}

const subscribe = (subscription: unknown = SUBSCRIPTION) => h.post("/api/push/subscriptions", subscription);
const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const cardRun = async (workItemId: number) =>
  (await h.get("/api/board")).body.pipelines[0].buckets.flatMap((b: any) => b.workItems).find((w: any) => w.id === workItemId)?.run;


/** A single-select question, as AskUserQuestion asks it. */
const QUESTION = {
  question: "Which database should we use?",
  header: "Database",
  multiSelect: false,
  options: [
    { label: "SQLite", description: "One file, no server." },
    { label: "Postgres", description: "A server we already run." },
  ],
};

/** Moves the Work Item and lets its Run fail, which notifies. */
async function moveAndFail(workItemId: number, bucketId: number) {
  h.claude.hold();
  expect((await move(workItemId, bucketId)).status).toBe(200);
  (await h.claude.nextRun()).exit("Claude crashed.");
  await h.settledRun(workItemId);
}

/** Drops Done, so Implement is the Pipeline's last Bucket, and a Run finishing there notifies. */
const endAtImplement = (done: number) => h.del(`/api/buckets/${done}`);

const shown = (workItemId: number, title: string, body: string): PushMessage => ({
  title,
  options: { tag: `work-item-${workItemId}`, body, requireInteraction: true, data: { url: `/#/work-item/${workItemId}` } },
});
/** The Work Items whose notification the open app was told to close since last asked. */
const clears = async () => (await sse!.take("notification.cleared")).map(e => e.data);
const cleared = (workItemId: number) => ({ tag: `work-item-${workItemId}` });

describe("Push subscriptions", () => {
  test("the app gets the key to subscribe with, and its subscription is saved", async () => {
    h = await createHarness();
    expect((await h.get("/api/push/key")).body).toEqual({ publicKey: h.push.publicKey });
    expect((await subscribe()).status).toBe(201);
  });

  test("are refused when they aren't a Web Push subscription", async () => {
    h = await createHarness();
    for (const bad of [{}, { endpoint: "push.example" }, { endpoint: "https://push.example/x", keys: { p256dh: "BKey" } }, "nope"]) {
      expect((await subscribe(bad)).body).toEqual({ error: "That isn't a Web Push subscription." });
    }
  });

  test("persist across restarts, and subscribing again doesn't send twice", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "app.sqlite");
    const [analyze] = await setUp({ dbPath });
    await h.close();

    // The orchestrator restarts, and the browser subscribes again with the same endpoint.
    h = await createHarness({ dbPath });
    await subscribe();
    await moveAndFail(1, analyze);
    expect(h.push.sent).toHaveLength(1);
    expect(h.push.sent[0]!.endpoint).toBe(SUBSCRIPTION.endpoint);
  });

  test("are dropped once the push service says they're gone", async () => {
    const [analyze] = await setUp();
    await subscribe({ ...SUBSCRIPTION, endpoint: "https://push.example/sub-2" });
    h.push.gone.add(SUBSCRIPTION.endpoint);
    await moveAndFail(1, analyze);
    h.push.gone.clear();
    h.push.take();

    await moveAndFail(2, analyze);
    expect(h.push.sent.map(s => s.endpoint)).toEqual(["https://push.example/sub-2"]);
  });
});

describe("A Sticky Notification", () => {
  // A Run that finishes and advances its Work Item needs nothing from the user, so sends none: see advance.test.ts.
  test("is sent when a Run finishes in the last Bucket, tagged by Work Item, staying until dismissed and opening that Work Item", async () => {
    const [analyze, , done] = await setUp();
    await endAtImplement(done);
    expect((await move(1, analyze)).status).toBe(200);
    // Analyze's Run hands #1 on to Implement without a word; Implement's has nowhere to send it.
    expect(await h.nextPushes()).toEqual([shown(1, "#1 Login page", "Implement finished. It's the last Bucket in Features.")]);
  });

  test("names the Instance it came from, when the orchestrator has a name", async () => {
    const [analyze, , done] = await setUp({ instanceName: "personal" });
    await endAtImplement(done);
    expect((await move(1, analyze)).status).toBe(200);
    expect(await h.nextPushes()).toEqual([shown(1, "[personal] #1 Login page", "Implement finished. It's the last Bucket in Features.")]);
  });

  test("is sent when a Run fails", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);
    expect(h.push.take()).toEqual([shown(1, "#1 Login page", "Analyze failed: Claude crashed.")]);
  });

  test("is sent when a Run awaits approval, and cleared once every request is answered", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    const push = fake.ask("Bash", { command: "git push" });
    const remove = fake.ask("Bash", { command: "rm -rf build" });
    while ((await cardRun(1))?.approvals.length !== 2) await Bun.sleep(5);
    expect(h.push.take()).toEqual([
      shown(1, "#1 Login page", "Analyze wants to use Bash(git push)."),
      shown(1, "#1 Login page", "Analyze wants to use Bash(rm -rf build)."),
    ]);

    const [first, second] = (await cardRun(1)).approvals;
    await h.post(`/api/approvals/${first.id}`, { decision: "approve" });
    await push;
    // Still waiting on the other request, which the notification now shows.
    expect(h.push.take()).toEqual([shown(1, "#1 Login page", "Analyze wants to use Bash(rm -rf build).")]);
    expect(await clears()).toEqual([]);
    await h.post(`/api/approvals/${second.id}`, { decision: "deny" });
    await remove;
    expect(h.push.take()).toEqual([]);
    expect(await clears()).toEqual([cleared(1)]);

    fake.exit("Claude crashed.");
    await h.settledRun(1);
    expect(h.push.take()).toEqual([shown(1, "#1 Login page", "Analyze failed: Claude crashed.")]);
  });

  test("is sent when a Run asks a Question, and cleared once it's answered", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    const decision = fake.ask("AskUserQuestion", { questions: [QUESTION, { ...QUESTION, question: "Which port?" }] });
    while ((await cardRun(1))?.status !== "awaiting_answer") await Bun.sleep(5);
    expect(h.push.take()).toEqual([shown(1, "#1 Login page", "Analyze has a question: Which database should we use?")]);

    const [{ id }] = (await h.get("/api/board")).body.questions;
    await h.post(`/api/questions/${id}/answer`, { answers: { [QUESTION.question]: ["SQLite"], "Which port?": ["Postgres"] } });
    await decision;
    expect(h.push.take()).toEqual([]);
    expect(await clears()).toEqual([cleared(1)]);
    fake.exit();
    await h.settledRun(1);
  });

  test("for a Question gives way to a pending Approval once it's answered, and that clears it in turn", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    const push = fake.ask("Bash", { command: "git push" });
    while ((await cardRun(1))?.status !== "awaiting_approval") await Bun.sleep(5);
    const decision = fake.ask("AskUserQuestion", { questions: [QUESTION] });
    while ((await cardRun(1))?.status !== "awaiting_answer") await Bun.sleep(5);
    expect(h.push.take()).toEqual([
      shown(1, "#1 Login page", "Analyze wants to use Bash(git push)."),
      shown(1, "#1 Login page", "Analyze has a question: Which database should we use?"),
    ]);

    const [{ id }] = (await h.get("/api/board")).body.questions;
    await h.post(`/api/questions/${id}/answer`, { answers: { [QUESTION.question]: ["SQLite"] } });
    await decision;
    // Still waiting on the Approval, which the notification now shows.
    expect(h.push.take()).toEqual([shown(1, "#1 Login page", "Analyze wants to use Bash(git push).")]);
    expect(await clears()).toEqual([]);
    await h.post(`/api/approvals/${(await cardRun(1)).approvals[0].id}`, { decision: "deny" });
    await push;
    expect(await clears()).toEqual([cleared(1)]);
    fake.exit();
    await h.settledRun(1);
  });

  test("is one per Work Item: each has its own tag", async () => {
    const [analyze] = await setUp();
    await moveAndFail(1, analyze);
    await moveAndFail(2, analyze);
    expect(h.push.take().map(m => m.options.tag)).toEqual(["work-item-1", "work-item-2"]);
  });

  test("is replaced, when the orchestrator restarts, for a Run it interrupted", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "app.sqlite");
    const [analyze] = await setUp({ dbPath });
    h.claude.hold();
    await move(1, analyze);
    void (await h.claude.nextRun()).ask("Bash", { command: "git push" });
    while ((await cardRun(1))?.status !== "awaiting_approval") await Bun.sleep(5);
    sse!.close();
    await h.close();

    h = await createHarness({ dbPath });
    expect(h.push.take()).toEqual([
      shown(1, "#1 Login page", "Analyze was interrupted when the orchestrator stopped. Retry it to run it again."),
    ]);
  });

  test("isn't sent when nobody has subscribed", async () => {
    const [analyze] = await setUp({ subscribed: false });
    await moveAndFail(1, analyze);
    expect(h.push.sent).toEqual([]);
  });
});

describe("A Work Item's Sticky Notification is closed in the open app, never by a push that shows nothing, when it", () => {
  test("moves into a Prompt Bucket", async () => {
    const [analyze, implement] = await setUp();
    await moveAndFail(1, analyze);
    h.push.take();
    await clears();
    expect((await move(1, implement)).status).toBe(200);
    expect(await clears()).toEqual([cleared(1)]);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);
    expect(h.push.take()).toEqual([shown(1, "#1 Login page", "Implement failed: Claude crashed.")]);
  });

  test("moves into a Status Bucket", async () => {
    const [analyze, , done] = await setUp();
    h.claude.hold();
    expect((await move(1, analyze)).status).toBe(200);
    (await h.claude.nextRun()).succeed(); // Analyze relays it on to Implement,
    (await h.claude.nextRun()).exit("Claude crashed."); // where it stays, with a notification
    await h.settledRun(1);
    await clears();
    expect((await move(1, done)).status).toBe(200);
    expect(await clears()).toEqual([cleared(1)]);
  });

  test("is retried", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);
    await clears();

    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);
    expect(await clears()).toEqual([cleared(1)]);
    (await h.claude.nextRun()).exit("Claude crashed."); // ends it where it is, rather than relaying it on
    await h.settledRun(1);
  });

  test("is stopped", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    const decision = fake.ask("Bash", { command: "git push" });
    while ((await cardRun(1))?.status !== "awaiting_approval") await Bun.sleep(5);
    h.push.take();

    expect((await h.post("/api/work-items/1/stop")).status).toBe(202);
    expect(await clears()).toEqual([cleared(1)]);
    fake.exit();
    await decision;
    await h.settledRun(1);
    expect(h.push.take()).toEqual([]); // a stopped Run needs nothing more
  });

  test("is stopped, even when Claude finished before the Stop reached it", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();

    expect((await h.post("/api/work-items/1/stop")).status).toBe(202);
    fake.succeed();
    expect(await h.settledRun(1)).toMatchObject({ status: "finished" });
    expect(h.push.take()).toEqual([]); // the user already dealt with it
  });

  test("is stopped while its Run awaits an answer, abandoning the Question", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    const decision = fake.ask("AskUserQuestion", { questions: [QUESTION] });
    while ((await cardRun(1))?.status !== "awaiting_answer") await Bun.sleep(5);
    h.push.take();

    expect((await h.post("/api/work-items/1/stop")).status).toBe(202);
    expect(await clears()).toEqual([cleared(1)]);
    fake.exit();
    await decision;
    await h.settledRun(1);
    expect(h.push.take()).toEqual([]);
  });

  test("finishes while its Question is still pending, abandoning it", async () => {
    const [analyze] = await setUp();
    h.claude.hold();
    await move(1, analyze);
    const fake = await h.claude.nextRun();
    const decision = fake.ask("AskUserQuestion", { questions: [QUESTION] });
    while ((await cardRun(1))?.status !== "awaiting_answer") await Bun.sleep(5);
    h.push.take();

    fake.succeed();
    expect(await decision).toMatchObject({ behavior: "deny" });
    expect(await clears()).toEqual([cleared(1)]);
    (await h.claude.nextRun()).succeed(); // Implement's, which it moved on to
    await h.arrivesIn(1, "Done");
    expect(h.push.take()).toEqual([]);
  });

  test("is cleaned up", async () => {
    const [analyze, , done] = await setUp();
    await endAtImplement(done); // so the Work Item finishes its Pipeline with a notification
    expect((await move(1, analyze)).status).toBe(200);
    await h.nextPushes();
    await clears();

    expect((await h.post("/api/work-items/1/clean-up")).body).toEqual({});
    expect(await clears()).toEqual([cleared(1)]);
  });

  test("but nothing is sent when it has no notification on screen", async () => {
    const [analyze] = await setUp();
    expect((await move(1, analyze)).status).toBe(200);
    await h.arrivesIn(1, "Done"); // relayed on without a notification
    expect((await h.post("/api/work-items/1/stop")).status).toBe(409); // nothing to stop
    expect((await move(2, analyze)).status).toBe(200);
    await h.arrivesIn(2, "Done");
    expect(await clears()).toEqual([]);
  });
});
