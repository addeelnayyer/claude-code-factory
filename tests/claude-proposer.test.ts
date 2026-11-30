import { expect, test } from "bun:test";
import { createClaudeAllowlistProposer } from "../src/server/claude/claude-proposer.ts";
import { ProposalError } from "../src/server/claude/proposer.ts";
import { FakeClaudeRunner } from "./support/fake-claude.ts";

const request = { prompt: "Implement {workItem} test-first, then push.", cwd: "/repos/web-app" };

/** A proposer on a held fake Claude, and the proposal it's making. */
async function proposing(opts: { timeoutMs?: number } = {}) {
  const claude = new FakeClaudeRunner();
  claude.hold();
  const proposal = createClaudeAllowlistProposer(claude, opts).propose(request);
  return { proposal, run: await claude.nextRun() };
}

const result = (text: string, isError = false) => ({ type: "result", subtype: "success", is_error: isError, result: text });

test("runs Claude read-only in the clone, with the Prompt to analyze, and returns the patterns it proposes", async () => {
  const { proposal, run } = await proposing();
  expect(run.spec).toMatchObject({ cwd: "/repos/web-app", resumeSessionId: null, allowedTools: ["Read", "Grep", "Glob"], onlyTools: ["Read", "Grep", "Glob"] });
  expect(run.spec.prompt).toContain(request.prompt);
  expect(await run.ask("Edit", { file_path: "x" })).toMatchObject({ behavior: "deny" });

  run.emit(result('Here it is:\n```json\n{"patterns": ["Edit", "Bash(bun test:*)", "Bash(git push:*)"]}\n```'));
  run.exit();
  expect(await proposal).toEqual(["Edit", "Bash(bun test:*)", "Bash(git push:*)"]);
});

test("fails when Claude's answer isn't a list of tool patterns", async () => {
  const { proposal, run } = await proposing();
  run.emit(result("I'd allow Edit."));
  run.exit();
  await expect(proposal).rejects.toEqual(new ProposalError("Claude's answer wasn't a list of tool patterns."));
});

test("fails when Claude reports an error or exits unsuccessfully", async () => {
  const failed = await proposing();
  failed.run.emit(result("Credit balance is too low", true));
  failed.run.exit();
  await expect(failed.proposal).rejects.toEqual(new ProposalError("Claude couldn't propose an Allowlist: Credit balance is too low"));

  const crashed = await proposing();
  crashed.run.exit("Claude exited with code 1.");
  await expect(crashed.proposal).rejects.toEqual(new ProposalError("Claude exited with code 1."));
});

test("stops Claude when it takes too long", async () => {
  const { proposal, run } = await proposing({ timeoutMs: 20 });
  await run.stopRequested;
  run.exit();
  await expect(proposal).rejects.toEqual(new ProposalError("Claude took too long to propose an Allowlist."));
});
