import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BASELINE } from "../src/server/allowlist.ts";
import { riskOf } from "../src/server/board.ts";
import { createScratch } from "./support/git-repo.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
let scratch: ReturnType<typeof createScratch>;
afterEach(async () => {
  await h?.close();
  scratch?.cleanup();
});

let clone: string;

/** ADO project Web with repo web-app bound to a real clone, an empty Pipeline Features, and Work Item 1. Returns the Pipeline. */
async function setUp(opts: { dbPath?: string } = {}) {
  h = await createHarness(opts);
  scratch ??= createScratch();
  h.ado.addRepo("Web", "web-app");
  h.ado.add({ id: 1, title: "Login", type: "User Story", state: "Active", project: "Web" });
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
  clone = scratch.clone(`web-app-${crypto.randomUUID()}`, "https://dev.azure.com/contoso/Web/_git/web-app");
  const binding = await h.post("/api/repo-bindings", {
    project: "Web",
    repo: "web-app",
    localPath: clone,
    baseBranch: "main",
    worktreeRoot: join(scratch.root, "worktrees"),
  });
  return (await h.post("/api/pipelines", { name: "Features", repoBindingId: binding.body.id })).body.id as number;
}

const addBucket = async (pipelineId: number, body: object) => (await h.post(`/api/pipelines/${pipelineId}/buckets`, body)).body.id as number;
const bucket = async (id: number) => (await h.get("/api/board")).body.pipelines.flatMap((p: any) => p.buckets).find((b: any) => b.id === id);
const review = (id: number, patterns: string[]) => h.post(`/api/buckets/${id}/allowlist/review`, { patterns });
const move = (bucketId: number) => h.put("/api/work-items/1/placement", { bucketId });
const baseline = BASELINE.map(pattern => ({ pattern, proposed: false }));

describe("Saving a Prompt", () => {
  test("asks Claude to propose an Allowlist, reading the Prompt in the Repo Binding's clone", async () => {
    const pipelineId = await setUp();
    h.proposer.hold();
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem} test-first." });

    const proposal = await h.proposer.nextProposal();
    expect(proposal.request).toEqual({ prompt: "Implement {workItem} test-first.", cwd: clone });
    expect((await bucket(id)).review).toEqual({ status: "proposing" });
    expect((await move(id)).body.error).toBe("Claude is still proposing an Allowlist for Implement's Prompt. Review it to enable the Bucket.");
    proposal.answer([]);
  });

  test("shows the proposal merged with the read-only baseline, and the Bucket waits for its review", async () => {
    const pipelineId = await setUp();
    const events = await h.events();
    h.proposer.patterns = ["Edit", "Read", " Bash(bun test:*) ", "Edit"];
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });

    expect(await h.proposal(id)).toEqual({
      status: "proposed",
      entries: [...baseline, { pattern: "Edit", proposed: true }, { pattern: "Bash(bun test:*)", proposed: true }],
    });
    expect((await bucket(id)).allowlist).toEqual(BASELINE); // nothing is allowed until it's reviewed
    expect((await move(id)).body.error).toBe("Implement's Allowlist hasn't been reviewed for its Prompt. Review it to enable the Bucket.");
    await events.next("board.changed"); // the Bucket was added
    await events.next("board.changed"); // the proposal arrived
    events.close();
  });

  test("by renaming the Bucket, without changing the Prompt, asks for nothing", async () => {
    const pipelineId = await setUp();
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });
    await h.review(id);

    await h.put(`/api/buckets/${id}`, { name: "Build", prompt: "Implement {workItem}." });
    expect(h.proposer.requests).toHaveLength(1);
    expect((await bucket(id)).review).toBeNull();
  });

  test("asks for nothing while the Bucket has no Prompt", async () => {
    const pipelineId = await setUp();
    const id = await addBucket(pipelineId, { name: "Implement" });
    expect(h.proposer.requests).toEqual([]);
    expect((await bucket(id)).review).toBeNull();
    expect((await move(id)).body.error).toBe("Implement has no Prompt yet. Write one to enable it.");
  });
});

describe("Reviewing the proposal", () => {
  test("saves the accepted, edited and removed entries as the Allowlist, and enables the Bucket", async () => {
    const pipelineId = await setUp();
    h.proposer.patterns = ["Edit", "Bash(bun test:*)"];
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });
    await h.proposal(id);

    const res = await review(id, ["Read", "Grep", "Edit", " Bash(bun test --bail:*) ", "Edit"]);
    expect(res.status).toBe(200);
    const reviewed = await bucket(id);
    expect(reviewed.allowlist).toEqual(["Read", "Grep", "Edit", "Bash(bun test --bail:*)"]);
    expect(reviewed.review).toBeNull();

    expect((await move(id)).status).toBe(200);
    await h.settledRun(1);
    expect(h.claude.specs[0]!.allowedTools).toEqual(["Read", "Grep", "Edit", "Bash(bun test --bail:*)"]);
  });

  test("is needed again after the Prompt changes, and a proposal for the old Prompt is dropped", async () => {
    const pipelineId = await setUp();
    h.proposer.hold();
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });
    const first = await h.proposer.nextProposal();
    await h.put(`/api/buckets/${id}`, { name: "Implement", prompt: "Implement {workItem}, then push." });
    const second = await h.proposer.nextProposal();
    expect(second.request.prompt).toBe("Implement {workItem}, then push.");

    first.answer(["Edit"]);
    await Bun.sleep(10);
    expect((await bucket(id)).review).toEqual({ status: "proposing" });
    second.answer(["Bash(git push:*)"]);
    expect((await h.proposal(id)).entries.map((e: { pattern: string }) => e.pattern)).toEqual([...BASELINE, "Bash(git push:*)"]);

    await review(id, [...BASELINE, "Bash(git push:*)"]);
    await h.put(`/api/buckets/${id}`, { name: "Implement", prompt: "Implement {workItem}." });
    const third = await h.proposer.nextProposal();
    expect((await move(id)).status).toBe(409);
    third.answer([]);
  });

  test("never proposes AskUserQuestion or ExitPlanMode, which Runs always put to the user", async () => {
    const pipelineId = await setUp();
    h.proposer.patterns = ["AskUserQuestion", "Edit", "ExitPlanMode"];
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });

    expect((await h.proposal(id)).entries).toEqual([...baseline, { pattern: "Edit", proposed: true }]);
  });

  test("keeps what's already allowed, such as earlier approvals, on the list to review", async () => {
    const pipelineId = await setUp();
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });
    await review(id, ["Read", "Bash(bun run lint)"]);

    h.proposer.patterns = ["Edit", "Bash(bun run lint)"];
    await h.put(`/api/buckets/${id}`, { name: "Implement", prompt: "Implement {workItem} and lint it." });
    expect((await h.proposal(id)).entries).toEqual([
      ...baseline,
      { pattern: "Bash(bun run lint)", proposed: false },
      { pattern: "Edit", proposed: true },
    ]);
  });

  test("can be done without waiting for Claude, which then proposes nothing", async () => {
    const pipelineId = await setUp();
    h.proposer.hold();
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });
    const proposal = await h.proposer.nextProposal();

    expect((await review(id, ["Read", "Edit"])).status).toBe(200);
    proposal.answer(["Bash(git push:*)"]);
    await Bun.sleep(10);
    const reviewed = await bucket(id);
    expect(reviewed.review).toBeNull();
    expect(reviewed.allowlist).toEqual(["Read", "Edit"]);
  });

  test("is refused for a Bucket without a Prompt, a Status Bucket, a missing Bucket, or entries that aren't text", async () => {
    const pipelineId = await setUp();
    h.ado.setStates("Web", "User Story", [{ name: "Active", closed: false }, { name: "Resolved", closed: false }]);
    const empty = await addBucket(pipelineId, { name: "Implement" });
    const status = await addBucket(pipelineId, { name: "Resolved", state: "Resolved" });

    expect((await review(empty, ["Read"])).body).toEqual({ error: "Implement has no Prompt yet. Write one, then review its Allowlist." });
    expect((await review(status, ["Read"])).body).toEqual({ error: "Resolved is a Status Bucket. It runs nothing, so it has no Allowlist." });
    expect((await review(999, ["Read"])).status).toBe(404);
    expect((await review(empty, ["Read", ""])).status).toBe(400);
  });
});

describe("Risky patterns", () => {
  test("are flagged in the review: pushes, deletions, commands that change a Tracker, and any shell command", async () => {
    const pipelineId = await setUp();
    h.proposer.patterns = [
      "Edit",
      "Bash(git push:*)",
      "Bash(git:*)",
      "Bash(rm -rf dist)",
      "Bash(git branch -D ado/1-login)",
      "Bash(az boards work-item update:*)",
      "Bash(az boards work-item show:*)",
      "mcp__azure-devops__wit_update_work_item",
      "mcp__azure-devops__wit_get_work_item",
      "Bash",
      "Bash(bun test:*)",
      "Bash(git -C ../other push origin main)",
      "Bash(curl:*)",
      "Bash(git stash drop)",
      "Bash(git checkout -- .)",
      "Bash(gh issue create:*)",
      "Bash(gh issue edit 68 --add-label ready-for-agent)",
      "Bash(gh issue close:*)",
      "Bash(gh issue reopen 68)",
      "Bash(gh issue comment:*)",
      "Bash(gh pr create:*)",
      "Bash(gh pr merge 12 --squash)",
      "Bash(gh pr close:*)",
      "Bash(gh pr comment:*)",
      "Bash(gh pr review:*)",
      "Bash(gh release create v1.0.0)",
      "Bash(gh api -X POST repos/o/r/issues)",
      "Bash(gh api --method=PATCH repos/o/r/issues/68)",
      "Bash(gh api repos/o/r/issues/68/comments -f body=Done)",
      "Bash(gh issue:*)",
      "Bash(gh api:*)",
      "Bash(gh:*)",
      "Bash(gh api repos/o/r:*)",
      "Bash(gh api graphql:*)",
      "Bash(gh api --method:*)",
      "Bash(gh api -X GET repos/o/r/issues/68 && gh api -X DELETE repos/o/r)",
      "Bash(gh -R o/r issue create:*)",
      "Bash(gh --repo o/r pr merge 12)",
      "Bash(gh -R o/r:*)",
      "Bash(gh api -X GET repos/o/r:*)",
      "Bash(git -C ../other:*)",
      "Bash(curl https://dev.azure.com/org:*)",
      "Bash(gh issue view:*)",
      "Bash(gh issue list --label ready-for-agent)",
      "Bash(gh pr view 12 --comments)",
      "Bash(gh pr list:*)",
      "Bash(gh api repos/o/r/issues/68)",
      "Bash(gh api -X GET search/issues -f q=bug)",
    ];
    const id = await addBucket(pipelineId, { name: "Ship", prompt: "Ship {workItem}." });

    const risks = Object.fromEntries((await h.proposal(id)).entries.map((e: { pattern: string }) => [e.pattern, riskOf(e.pattern)]));
    expect(risks).toEqual({
      ...Object.fromEntries(BASELINE.map(p => [p, null])),
      Edit: null,
      "Bash(git push:*)": "Pushes to the remote.",
      "Bash(git:*)": "Pushes to the remote. Deletes files or branches.",
      "Bash(rm -rf dist)": "Deletes files or branches.",
      "Bash(git branch -D ado/1-login)": "Deletes files or branches.",
      "Bash(az boards work-item update:*)": "Changes Azure DevOps.",
      "Bash(az boards work-item show:*)": null,
      "mcp__azure-devops__wit_update_work_item": "Changes Azure DevOps.",
      "mcp__azure-devops__wit_get_work_item": null,
      Bash: "Runs any shell command, including pushes and deletions.",
      "Bash(bun test:*)": null,
      "Bash(git -C ../other push origin main)": "Pushes to the remote.",
      "Bash(curl:*)": "Changes Azure DevOps.",
      "Bash(git stash drop)": "Deletes files or branches.",
      "Bash(git checkout -- .)": "Deletes files or branches.",
      "Bash(gh issue create:*)": "Changes GitHub.",
      "Bash(gh issue edit 68 --add-label ready-for-agent)": "Changes GitHub.",
      "Bash(gh issue close:*)": "Changes GitHub.",
      "Bash(gh issue reopen 68)": "Changes GitHub.",
      "Bash(gh issue comment:*)": "Changes GitHub.",
      "Bash(gh pr create:*)": "Changes GitHub.",
      "Bash(gh pr merge 12 --squash)": "Changes GitHub.",
      "Bash(gh pr close:*)": "Changes GitHub.",
      "Bash(gh pr comment:*)": "Changes GitHub.",
      "Bash(gh pr review:*)": "Changes GitHub.",
      "Bash(gh release create v1.0.0)": "Changes GitHub.",
      "Bash(gh api -X POST repos/o/r/issues)": "Changes GitHub.",
      "Bash(gh api --method=PATCH repos/o/r/issues/68)": "Changes GitHub.",
      "Bash(gh api repos/o/r/issues/68/comments -f body=Done)": "Changes GitHub.",
      "Bash(gh issue:*)": "Changes GitHub.",
      "Bash(gh api:*)": "Changes GitHub.",
      "Bash(gh:*)": "Changes GitHub.",
      "Bash(gh api repos/o/r:*)": "Changes GitHub.",
      "Bash(gh api graphql:*)": "Changes GitHub.",
      "Bash(gh api --method:*)": "Changes GitHub.",
      "Bash(gh api -X GET repos/o/r/issues/68 && gh api -X DELETE repos/o/r)": "Changes GitHub.",
      "Bash(gh -R o/r issue create:*)": "Changes GitHub.",
      "Bash(gh --repo o/r pr merge 12)": "Changes GitHub.",
      // A prefix that could still be given a risky subcommand or method.
      "Bash(gh -R o/r:*)": "Changes GitHub.",
      "Bash(gh api -X GET repos/o/r:*)": "Changes GitHub.",
      "Bash(git -C ../other:*)": "Pushes to the remote.",
      "Bash(curl https://dev.azure.com/org:*)": "Changes Azure DevOps.",
      "Bash(gh issue view:*)": null,
      "Bash(gh issue list --label ready-for-agent)": null,
      "Bash(gh pr view 12 --comments)": null,
      "Bash(gh pr list:*)": null,
      "Bash(gh api repos/o/r/issues/68)": null,
      "Bash(gh api -X GET search/issues -f q=bug)": null,
    });
  });
});

describe("When Claude can't propose", () => {
  test("the review shows why, with the baseline to review by hand, and Claude can be asked again", async () => {
    const pipelineId = await setUp();
    h.proposer.hold();
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });
    (await h.proposer.nextProposal()).fail("Claude exited with code 1.");

    expect(await h.proposal(id)).toEqual({ status: "failed", error: "Claude exited with code 1.", entries: baseline });
    expect((await move(id)).status).toBe(409);

    expect((await h.post(`/api/buckets/${id}/allowlist/proposal`)).status).toBe(202);
    expect((await bucket(id)).review).toEqual({ status: "proposing" });
    (await h.proposer.nextProposal()).answer(["Edit"]);
    expect((await h.proposal(id)).status).toBe("proposed");
  });

  test("asking again is refused for a Bucket without a Prompt", async () => {
    const pipelineId = await setUp();
    const id = await addBucket(pipelineId, { name: "Implement" });
    expect((await h.post(`/api/buckets/${id}/allowlist/proposal`)).body).toEqual({ error: "Implement has no Prompt yet. Write one, then review its Allowlist." });
  });

  test("a proposal cut short by a restart shows as failed", async () => {
    scratch = createScratch();
    const dbPath = join(scratch.root, "board.sqlite");
    const pipelineId = await setUp({ dbPath });
    h.proposer.hold();
    const id = await addBucket(pipelineId, { name: "Implement", prompt: "Implement {workItem}." });
    await h.proposer.nextProposal();
    await h.close();

    h = await createHarness({ dbPath });
    expect((await bucket(id)).review).toEqual({
      status: "failed",
      error: "The app restarted before Claude proposed an Allowlist. Ask again, or review it by hand.",
      entries: baseline,
    });
  });
});
