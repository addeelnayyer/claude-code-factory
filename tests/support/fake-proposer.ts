import { ProposalError, type AllowlistProposer, type ProposalRequest } from "../../src/server/claude/proposer.ts";

/** A proposal the test answers: with patterns, or with a failure. */
export type FakeProposal = { request: ProposalRequest; answer(patterns: string[]): void; fail(message: string): void };

/**
 * Scripted Allowlist Proposer. By default it proposes `patterns` straight away; after `hold()`, proposals wait for the
 * test to take them with `nextProposal()` and answer them.
 */
export class FakeAllowlistProposer implements AllowlistProposer {
  readonly requests: ProposalRequest[] = [];
  patterns: string[] = [];
  private holding = false;
  private started: FakeProposal[] = [];
  private waiters: ((proposal: FakeProposal) => void)[] = [];

  hold() {
    this.holding = true;
  }

  /** The next proposal to start (or the oldest one not yet taken), waiting up to `timeoutMs`. */
  nextProposal(timeoutMs = 1000): Promise<FakeProposal> {
    const proposal = this.started.shift();
    if (proposal) return Promise.resolve(proposal);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no proposal started within ${timeoutMs}ms`)), timeoutMs);
      this.waiters.push(p => {
        clearTimeout(timer);
        resolve(p);
      });
    });
  }

  propose(request: ProposalRequest): Promise<string[]> {
    this.requests.push(request);
    if (!this.holding) return Promise.resolve([...this.patterns]);
    return new Promise((resolve, reject) => {
      const proposal: FakeProposal = { request, answer: resolve, fail: message => reject(new ProposalError(message)) };
      const waiter = this.waiters.shift();
      if (waiter) waiter(proposal);
      else this.started.push(proposal);
    });
  }
}
