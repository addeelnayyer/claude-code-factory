import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { PushMessage } from "../src/server/push/sender.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, pollUntil, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch> | undefined;
let sse: Awaited<ReturnType<Harness["events"]>> | undefined;
afterEach(async () => {
  sse?.close();
  sse = undefined;
  await h?.close();
  scratch?.cleanup();
  scratch = undefined;
});

/**
 * ADO project Web with repo web-app bound to a real clone, Work Items 1 and 2, the browser subscribed to push, and a
 * Pipeline Features with the given Buckets in order, as the harness's addBuckets reads them.
 */
async function setUp(specs: string[], { dbPath, runLimit = 10 }: { dbPath?: string; runLimit?: number } = {}) {
  h = await createHarness({ dbPath });
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout", type: "User Story", state: "Active", project: "Web" },
  );
  await h.configure(["Web"], { runLimit });
  await h.post("/api/backlog/refresh");
  const localPath = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", { project: "Web", repo: "web-app", localPath, baseBranch: "main", worktreeRoot: join(scratch.root, "worktrees") });
  const { id: pipelineId } = (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body;
  const ids = await h.addBuckets(pipelineId, specs);
  expect((await h.post("/api/push/subscriptions", { endpoint: "https://push.example/sub-1", keys: { p256dh: "BKey", auth: "secret" } })).status).toBe(201);
  sse = await h.events();
  return ids;
}

const move = (workItemId: number, bucketId: number) => h.put(`/api/work-items/${workItemId}/placement`, { bucketId });
const buckets = async () => (await h.get("/api/board")).body.pipelines[0].buckets;
const runs = async (workItemId: number) => (await h.get(`/api/work-items/${workItemId}/runs`)).body.runs as { bucketName: string; status: string }[];
const shown = (workItemId: number, title: string, body: string): PushMessage => ({
  title: `#${workItemId} ${title}`,
  options: { tag: `work-item-${workItemId}`, body, requireInteraction: true, data: { url: `/#/work-item/${workItemId}` } },
});

describe("A Run that finishes", () => {
  test("moves its Work Item into the next Prompt Bucket, whose Run starts, and on into a Status Bucket, which sets its state", async () => {
    const [analyze] = await setUp(["Analyze", "Implement", "=Closed"]);
    expect((await move(1, analyze!)).status).toBe(200);

    await h.arrivesIn(1, "Closed");
    expect((await h.endedRuns(1, 2)).map(r => [r.bucketName, r.status])).toEqual([
      ["Analyze", "finished"],
      ["Implement", "finished"],
    ]);
    expect(h.claude.specs.map(s => s.prompt)).toEqual(["Analyze https://dev.azure.com/contoso/Web/_workitems/edit/1.", "Implement https://dev.azure.com/contoso/Web/_workitems/edit/1."]);
    expect(h.ado.item(1).state).toBe("Closed");
    expect((await buckets())[2].workItems[0]).toMatchObject({ id: 1, state: "Closed" });
    // A clean relay needs nothing from the user.
    expect(h.push.take()).toEqual([]);
  });

  test("queues the next Bucket's Run under the Run Limit", async () => {
    const [analyze] = await setUp(["Analyze", "Implement"], { runLimit: 1 });
    h.claude.hold();
    await move(1, analyze!);
    const first = await h.claude.nextRun();
    await move(2, analyze!);
    first.succeed();

    // #1 advanced, but #2's Run, dropped earlier, takes the only slot.
    await h.arrivesIn(1, "Implement");
    const implement = await pollUntil(1000, "#1 has no queued Run", async () => {
      const latest = (await runs(1)).at(-1)!;
      return latest.bucketName === "Implement" ? { value: latest } : null;
    });
    expect(implement.status).toBe("queued");
    const second = await h.claude.nextRun();
    expect(second.spec.prompt).toStartWith("Analyze");
    second.succeed();
    expect((await h.claude.nextRun()).spec.prompt).toStartWith("Implement");
  });

  test("in the last Bucket leaves its Work Item there, telling the user it finished", async () => {
    const [analyze] = await setUp(["Analyze"]);
    await move(1, analyze!);
    expect(await h.nextPushes()).toEqual([shown(1, "Login page", "Analyze finished. It's the last Bucket in Features.")]);
    expect(await h.bucketOf(1)).toBe("Analyze");
  });

  test("advances its Work Item live on the board", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    // Held, so the advance can't land among the move's own board changes.
    h.claude.hold();
    await move(1, analyze!);
    const run = await h.claude.nextRun();
    await sse!.take("board.changed");
    run.succeed();
    await h.arrivesIn(1, "Closed");
    expect((await sse!.take("board.changed", 50)).length).toBeGreaterThan(0);
  });

  test("advances after waiting for an Approval, once it finishes", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    const fake = await h.claude.nextRun();
    const asked = fake.ask("Bash", { command: "git push" });
    const approval = await pollUntil(1000, "no Approval", async () => {
      const run = (await buckets())[0].workItems[0]?.run;
      return run?.approvals.length ? { value: run.approvals[0] } : null;
    });
    await Bun.sleep(20);
    expect(await h.bucketOf(1)).toBe("Analyze");

    await h.post(`/api/approvals/${approval.id}`, { decision: "approve" });
    await asked;
    fake.succeed();
    await h.arrivesIn(1, "Closed");
  });
});

describe("A Run that doesn't finish", () => {
  test("leaves its Work Item in its Bucket when it fails", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);
    expect(await h.nextPushes()).toEqual([shown(1, "Login page", "Analyze failed: Claude crashed.")]);
    await Bun.sleep(20);
    expect(await h.bucketOf(1)).toBe("Analyze");
    expect(h.ado.item(1).state).toBe("Active");
  });

  test("leaves its Work Item in its Bucket when it's stopped, even if Claude finished before the Stop reached it", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    const fake = await h.claude.nextRun();
    await h.post("/api/work-items/1/stop");
    await fake.stopRequested;
    fake.succeed();
    expect((await h.settledRun(1)).status).toBe("finished");
    await Bun.sleep(20);
    expect(await h.bucketOf(1)).toBe("Analyze");
    expect(h.push.take()).toEqual([]);
  });
});

describe("An advance that's refused", () => {
  test("into a Prompt Bucket whose Allowlist isn't reviewed leaves the Work Item, with the reason", async () => {
    const [analyze] = await setUp(["Analyze", "?Implement"]);
    await move(1, analyze!);
    expect(await h.nextPushes()).toEqual([
      shown(1, "Login page", "Analyze finished, but #1 can't move on to Implement: Implement's Allowlist hasn't been reviewed for its Prompt. Review it to enable the Bucket."),
    ]);
    expect(await h.bucketOf(1)).toBe("Analyze");
    expect(await runs(1)).toHaveLength(1);
  });

  test("into a Prompt Bucket with no Prompt leaves the Work Item, with the reason", async () => {
    const [analyze] = await setUp(["Analyze"]);
    const pipelineId = (await h.get("/api/board")).body.pipelines[0].id;
    expect((await h.post(`/api/pipelines/${pipelineId}/buckets`, { name: "Implement" })).status).toBe(201);
    await move(1, analyze!);
    expect(await h.nextPushes()).toEqual([
      shown(1, "Login page", "Analyze finished, but #1 can't move on to Implement: Implement has no Prompt yet. Write one to enable it."),
    ]);
    expect(await h.bucketOf(1)).toBe("Analyze");
  });

  test("by ADO for the next Status Bucket's state leaves the Work Item, with ADO's reason", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    h.ado.failStateWriteWith("TF401320: Rule Error for field State.");
    await move(1, analyze!);
    expect(await h.nextPushes()).toEqual([
      shown(1, "Login page", "Analyze finished, but #1 can't move on to Closed: Azure DevOps didn't set #1 to Closed: TF401320: Rule Error for field State."),
    ]);
    expect(await h.bucketOf(1)).toBe("Analyze");
    expect(h.ado.item(1).state).toBe("Active");
  });

  test("for a Work Item that went out of scope during its Run leaves it, with the reason", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    const fake = await h.claude.nextRun();
    h.ado.update(1, { assignedTo: "someone@else" });
    await h.post("/api/backlog/refresh");
    fake.succeed();
    expect(await h.nextPushes()).toEqual([
      shown(1, "Login page", "Analyze finished, but #1 can't move on to Closed: #1 is out of scope in Azure DevOps, so it can't move. Clean it Up instead."),
    ]);
    expect(await h.bucketOf(1)).toBe("Analyze");
  });

  test("is cleared once the user moves the Work Item on, and the relay carries on", async () => {
    const [analyze, implement] = await setUp(["Analyze", "?Implement", "=Closed"]);
    await move(1, analyze!);
    await h.nextPushes();
    await h.review(implement!);

    expect((await move(1, implement!)).status).toBe(200);
    expect((await sse!.next("notification.cleared")).data).toEqual({ tag: "work-item-1" });
    await h.arrivesIn(1, "Closed");
  });
});

describe("A Status Bucket whose state ADO accepts", () => {
  const stateChanges = () => h.ado.stateChanges().map(([, , state]) => state);

  test("moves a dragged Work Item on into the next Prompt Bucket, whose Run starts", async () => {
    const [active] = await setUp(["=Active", "Implement"]);
    expect((await move(1, active!)).status).toBe(200);

    await h.arrivesIn(1, "Implement");
    expect((await h.endedRuns(1, 1)).map(r => [r.bucketName, r.status])).toEqual([["Implement", "finished"]]);
  });

  test("relays through several Status Buckets in a row, setting each state in order, into the first Prompt Bucket after them", async () => {
    const [analyze] = await setUp(["Analyze", "=Active", "=Resolved", "=Closed", "Implement", "=Removed"]);
    h.claude.hold();
    await move(1, analyze!);
    (await h.claude.nextRun()).succeed();

    await h.arrivesIn(1, "Implement");
    expect(stateChanges()).toEqual(["Active", "Resolved", "Closed"]);
    (await h.claude.nextRun()).succeed();
    await h.arrivesIn(1, "Removed");
    expect(stateChanges()).toEqual(["Active", "Resolved", "Closed", "Removed"]);
    expect(h.ado.item(1).state).toBe("Removed");
    expect(h.push.take()).toEqual([]);
  });

  test("relays through Status Buckets to the last Bucket, and stops there without a notification", async () => {
    const [active] = await setUp(["=Active", "=Resolved", "=Closed"]);
    expect((await move(1, active!)).status).toBe(200);

    await h.arrivesIn(1, "Closed");
    expect(stateChanges()).toEqual(["Active", "Resolved", "Closed"]);
    await Bun.sleep(20);
    expect(h.push.take()).toEqual([]);
  });

  test("in the last Bucket doesn't advance", async () => {
    const [analyze, closed] = await setUp(["Analyze", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);
    await h.nextPushes();

    expect((await move(1, closed!)).status).toBe(200);
    await Bun.sleep(20);
    expect(await h.bucketOf(1)).toBe("Closed");
    expect(h.push.take()).toEqual([]);
  });

  test("leaves the Work Item there, with ADO's reason, when ADO refuses the next Status Bucket's state", async () => {
    const [active] = await setUp(["=Active", "=Closed"]);
    h.ado.forbidTransition("Active", "Closed");
    expect((await move(1, active!)).status).toBe(200);

    expect(await h.nextPushes()).toEqual([
      shown(
        1,
        "Login page",
        "#1 is Active in Azure DevOps, but it can't move on to Closed: Azure DevOps didn't set #1 to Closed: TF401320: Rule Error for field State. Error code: InvalidTransition. Active can't change to Closed.",
      ),
    ]);
    expect(await h.bucketOf(1)).toBe("Active");
    expect(h.ado.item(1).state).toBe("Active");
  });

  test("leaves the Work Item there, with the reason, when the next Bucket refuses the move", async () => {
    const [active] = await setUp(["=Active", "?Implement"]);
    expect((await move(1, active!)).status).toBe(200);

    expect(await h.nextPushes()).toEqual([
      shown(1, "Login page", "#1 is Active in Azure DevOps, but it can't move on to Implement: Implement's Allowlist hasn't been reviewed for its Prompt. Review it to enable the Bucket."),
    ]);
    expect(await h.bucketOf(1)).toBe("Active");
    expect(await runs(1)).toEqual([]);
  });

  test("relays on once the user moves the Work Item on by hand after a refusal", async () => {
    const [active, implement] = await setUp(["=Active", "?Implement", "=Closed"]);
    await move(1, active!);
    await h.nextPushes();
    await h.review(implement!);

    expect((await move(1, implement!)).status).toBe(200);
    await h.arrivesIn(1, "Closed");
    expect(h.ado.item(1).state).toBe("Closed");
  });

  test("before the orchestrator started doesn't move its Work Item on when it starts", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "app.sqlite");
    const [active, implement] = await setUp(["=Active", "?Implement"], { dbPath });
    await move(1, active!);
    await h.nextPushes(); // refused: Implement isn't reviewed
    await h.review(implement!);
    sse!.close();
    sse = undefined;
    await h.close();

    h = await createHarness({ dbPath });
    await Bun.sleep(50);
    expect(await h.bucketOf(1)).toBe("Active");
    expect(await runs(1)).toEqual([]);
  });
});

describe("The relay carries on", () => {
  test("after a manual forward move into a Prompt Bucket whose Run finishes", async () => {
    const [analyze, implement] = await setUp(["Analyze", "Implement", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);

    expect((await move(1, implement!)).status).toBe(200);
    (await h.claude.nextRun()).succeed();
    await h.arrivesIn(1, "Closed");
  });

  test("after a Retry whose Run finishes", async () => {
    const [analyze] = await setUp(["Analyze", "=Closed"]);
    h.claude.hold();
    await move(1, analyze!);
    (await h.claude.nextRun()).exit("Claude crashed.");
    await h.settledRun(1);

    expect((await h.post("/api/work-items/1/retry")).status).toBe(201);
    (await h.claude.nextRun()).succeed();
    await h.arrivesIn(1, "Closed");
  });

  test("but not for Work Items whose Run finished before the orchestrator started", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "app.sqlite");
    const [analyze, implement] = await setUp(["Analyze", "?Implement"], { dbPath });
    await move(1, analyze!);
    await h.nextPushes(); // refused: Implement isn't reviewed
    await h.review(implement!);
    sse!.close();
    sse = undefined;
    await h.close();

    h = await createHarness({ dbPath });
    await Bun.sleep(50);
    expect(await h.bucketOf(1)).toBe("Analyze");
    expect(await runs(1)).toHaveLength(1);
  });
});
