import type { SignInCheck, SignInOutcome } from "../../src/server/claude/sign-in.ts";

/** Scripted sign-in check: answers `outcome`, Connected unless a test says otherwise. Counts how often it was asked. */
export class FakeSignInCheck implements SignInCheck {
  outcome: SignInOutcome = { condition: "connected" };
  calls = 0;

  async check() {
    this.calls++;
    return this.outcome;
  }
}
