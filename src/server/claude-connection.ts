// The Claude Connection: how this Instance is signed in to its Claude Code account, as the latest check or Run found.
// While it isn't Connected, new Runs wait in the queue as they do beyond the Run Limit.
import { signInCommand, signInFailure, type SignInCheck, type SignInOutcome } from "./claude/sign-in.ts";
import type { EventBus } from "./events.ts";
import type { ConnectionCondition } from "./tracker-connection.ts";

export type ClaudeConnection = {
  /** Null until the board has checked Claude, or a Run has heard from it. */
  condition: ConnectionCondition | null;
  /** When the latest check or Run found the condition. */
  checkedAt: string | null;
  /** Why Claude couldn't sign in, when it can't; safe to show. */
  error: string | null;
  /** The commands the user can run to sign in again; the board never runs them itself. */
  fixes: string[];
};

/** `onBack` is called when the connection is Connected again after it was lost, so Runs held meanwhile can start. */
export function createClaudeConnection({ signIn, events, onBack }: { signIn: SignInCheck; events: EventBus; onBack: () => void }) {
  let connection: ClaudeConnection = { condition: null, checkedAt: null, error: null, fixes: [] };
  let checking: Promise<ClaudeConnection> | null = null;

  function update(outcome: SignInOutcome) {
    const wasLost = holding();
    const lost = outcome.condition !== "connected";
    connection = {
      condition: outcome.condition,
      checkedAt: new Date().toISOString(),
      error: lost ? outcome.error : null,
      fixes: lost ? [signInCommand()] : [],
    };
    events.publish({ type: "claude-connection.changed", data: connection });
    if (wasLost && !lost) onBack();
  }

  /** Whether new Runs wait: Claude was found Signed out or Refused. Before the first check, Runs start. */
  function holding() {
    return connection.condition === "signed-out" || connection.condition === "refused";
  }

  return {
    read: () => connection,
    holding,

    /**
     * Updates the connection from a Run: `failure` is why it failed, or null when Claude answered it with a result. A
     * failure that isn't about signing in says nothing about the connection.
     */
    observeRun(failure: string | null) {
      if (failure === null) {
        if (connection.condition !== "connected") update({ condition: "connected" });
        return;
      }
      const condition = signInFailure(failure);
      if (condition) update({ condition, error: failure });
    },

    /** Checks Claude straight away; overlapping checks share one. */
    check(): Promise<ClaudeConnection> {
      return (checking ??= signIn
        .check()
        .then(outcome => {
          update(outcome);
          return connection;
        })
        .finally(() => (checking = null)));
    },
  };
}
