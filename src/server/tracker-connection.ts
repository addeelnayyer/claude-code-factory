// The Tracker Connection: how the board is signed in to one Tracker, as the latest call to it found. Every call the board
// makes to the Tracker goes through `track`, so the connection is never older than the latest call.
import { azLoginCommand } from "./ado/credentials.ts";
import { PAT_SETUP_COMMAND as ADO_PAT_SETUP_COMMAND } from "./ado/keychain.ts";
import type { EventBus } from "./events.ts";
import { PAT_SETUP_COMMAND as GITHUB_PAT_SETUP_COMMAND } from "./github/keychain.ts";
import { TrackerError, type CredentialSource, type Tracker, type TrackerGateway } from "./tracker.ts";

export type ConnectionCondition = "connected" | "signed-out" | "refused";

/** How each condition and Tracker is named to the user, in the Nav and in Sticky Notifications. */
export const CONDITION_LABELS: Record<ConnectionCondition, string> = { connected: "Connected", "signed-out": "Signed out", refused: "Refused" };
export type TrackerConnection = {
  tracker: Tracker;
  /** Null until the board has called the Tracker. */
  condition: ConnectionCondition | null;
  /** The credential the latest call was signed with; null when signed out. */
  source: CredentialSource | null;
  /** When the latest call to the Tracker ended. */
  checkedAt: string | null;
  /** Why the latest call failed, when the connection is lost; safe to show. */
  error: string | null;
  /** The commands the user can run to connect again; the board never runs them itself. */
  fixes: string[];
};

/** Each Tracker's commands for signing in: through its CLI, or by storing a PAT in the Keychain. */
const SIGN_INS: Record<Tracker, { cli: () => string; pat: string }> = {
  ado: { cli: azLoginCommand, pat: ADO_PAT_SETUP_COMMAND },
  github: { cli: () => "gh auth login", pat: GITHUB_PAT_SETUP_COMMAND },
};

/** The commands that fix the failure: signing in again with whichever credential the Tracker rejected, or either when there's none. */
function fixesFor(tracker: Tracker, error: TrackerError, source: CredentialSource | null): string[] {
  const { cli: signIn, pat } = SIGN_INS[tracker];
  const cli = signIn();
  if (error.kind === "unreachable") return [];
  if (error.kind === "rejected" && source) return [source === "pat" ? pat : cli];
  return [cli, pat];
}

export function createTrackerConnection({ tracker, events }: { tracker: Tracker; events: EventBus }) {
  let connection: TrackerConnection = { tracker, condition: null, source: null, checkedAt: null, error: null, fixes: [] };

  function update(next: Omit<TrackerConnection, "tracker" | "checkedAt">) {
    connection = { ...connection, ...next, checkedAt: new Date().toISOString() };
    events.publish({ type: "tracker-connection.changed", data: connection });
  }

  /**
   * Updates the connection from a call's outcome. A failure the Tracker answered itself (a rule it enforces, say) still
   * means the board is Connected; anything that isn't a TrackerError says nothing about the connection.
   */
  function observe(gateway: TrackerGateway, error?: unknown) {
    if (error !== undefined && !(error instanceof TrackerError)) return;
    const source = error?.kind === "signed-out" ? null : gateway.signedInWith();
    if (!error?.kind) return update({ condition: "connected", source, error: null, fixes: [] });
    update({ condition: error.kind === "signed-out" ? "signed-out" : "refused", source, error: error.message, fixes: fixesFor(tracker, error, source) });
  }

  return {
    read: () => connection,

    /**
     * The gateway with every call's outcome updating the connection; calls answer as they would without it. `calls` names
     * the methods that call the Tracker, when some answer without it (all do otherwise). Each method is wrapped once, on
     * first use.
     */
    track(gateway: TrackerGateway, calls?: readonly (keyof TrackerGateway)[]): TrackerGateway {
      const wrapped = new Map<PropertyKey, unknown>();
      const callsTracker = (key: PropertyKey) => key !== "signedInWith" && (!calls || calls.includes(key as keyof TrackerGateway));
      return new Proxy(gateway, {
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver);
          if (typeof value !== "function" || !callsTracker(key)) return value;
          if (!wrapped.has(key)) {
            wrapped.set(key, async (...args: unknown[]) => {
              try {
                const result = await value.apply(target, args);
                observe(target);
                return result;
              } catch (error) {
                observe(target, error);
                throw error;
              }
            });
          }
          return wrapped.get(key);
        },
      });
    },
  };
}
