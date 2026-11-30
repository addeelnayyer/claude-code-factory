// The Allowlist Proposer reads a Prompt and proposes the tools its Runs will need. Tests swap it for a scripted fake.

export type ProposalRequest = {
  /** The Prompt as written, with its Prompt Tokens. */
  prompt: string;
  /** The Repo Binding's local clone, which Claude may read to see how the repo builds and tests. */
  cwd: string;
};

export interface AllowlistProposer {
  /**
   * Proposes tool patterns, in Claude Code's `--allowedTools` syntax, that Runs of the Prompt will need. It reads, and
   * changes nothing. Throws ProposalError when it can't propose.
   */
  propose(request: ProposalRequest): Promise<string[]>;
}

/** Thrown when no proposal could be made; the message is safe to show the user. */
export class ProposalError extends Error {}
