import { PROMPT_TOKEN } from "../board.ts";
import { ProposalError, type AllowlistProposer, type ProposalRequest } from "./proposer.ts";
import { ClaudeRunError, type ClaudeEvent, type ClaudeRunner, type PermissionDecision } from "./runner.ts";

/** All a proposal may do: read the repo. */
const READ_ONLY = ["Read", "Grep", "Glob"];
const DENY: PermissionDecision = { behavior: "deny", message: "Proposing an Allowlist is read-only." };

const SYSTEM_PROMPT =
  "You propose Claude Code permissions. You only read: never change files, run commands or contact any service.";

/** What Claude is asked: the tools a headless Run of `prompt` in this repo will need, as JSON. */
const instructions = (prompt: string) => `Claude Code will run the Prompt below headless in this repository, once per Azure DevOps Work Item, with ${PROMPT_TOKEN} replaced by the Work Item's URL. Any tool it uses that isn't allowed in advance stops the Run until a person approves it.

Read the repository as much as you need (for example its README, package scripts, CLAUDE.md, AGENTS.md and skills) to work out which tools those Runs will need, then answer with only a JSON object: {"patterns": ["..."]}.

Write each pattern in Claude Code's --allowedTools syntax, such as Edit, Write, Bash(bun test:*), WebFetch(domain:learn.microsoft.com) or mcp__server__tool. Prefer narrow patterns, such as Bash(bun test:*) over Bash. Leave out Read, Grep, Glob, Bash(git status:*) and Bash(git diff:*), which are always allowed, and AskUserQuestion and ExitPlanMode, which always ask the user. Include pushes, deletions or commands that change Azure DevOps or GitHub only if the Prompt asks for them.

<prompt>
${prompt}
</prompt>`;

/**
 * Proposes an Allowlist by running Claude read-only in the Repo Binding's clone: it has only the tools that read the repo,
 * whatever the user's or repo's settings allow, and any other request is denied. Claude is stopped after `timeoutMs`.
 */
export function createClaudeAllowlistProposer(runner: ClaudeRunner, { timeoutMs = 3 * 60_000 } = {}): AllowlistProposer {
  return {
    async propose({ prompt, cwd }: ProposalRequest) {
      const signal = AbortSignal.timeout(timeoutMs);
      let result: ClaudeEvent | undefined;
      try {
        const events = runner.run(
          { cwd, prompt: instructions(prompt), systemPrompt: SYSTEM_PROMPT, resumeSessionId: null, allowedTools: READ_ONLY, onlyTools: READ_ONLY, askPermission: async () => DENY },
          { signal },
        );
        for await (const event of events) {
          if (event.type === "result") result = event;
        }
      } catch (e) {
        if (e instanceof ClaudeRunError) throw new ProposalError(e.message);
        throw e;
      }
      if (signal.aborted) throw new ProposalError("Claude took too long to propose an Allowlist.");
      if (!result || typeof result.result !== "string") throw new ProposalError("Claude ended without proposing an Allowlist.");
      if (result.is_error) throw new ProposalError(`Claude couldn't propose an Allowlist: ${result.result}`);
      return parseProposal(result.result);
    },
  };
}

/** The patterns in Claude's answer: the last `{"patterns": [...]}` object in it, which may sit in a code fence. */
function parseProposal(answer: string): string[] {
  for (const match of answer.match(/\{[^{}]*\}/g)?.reverse() ?? []) {
    try {
      const { patterns } = JSON.parse(match);
      if (Array.isArray(patterns) && patterns.every(p => typeof p === "string")) return patterns;
    } catch {
      // not JSON; try an earlier one
    }
  }
  throw new ProposalError("Claude's answer wasn't a list of tool patterns.");
}
