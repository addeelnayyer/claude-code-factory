import { useEffect, useState } from "react";
import { CONDITION_LABELS } from "../../server/tracker-connection.ts";
import { api, onServerEvent, type ClaudeConnection } from "../api.ts";
import { ConnectionIndicator } from "./TrackerConnectionIndicator.tsx";

/** Keeps whichever of the two readings was checked later; a listing may predate an event that overtook it. */
const fresher = (a: ClaudeConnection | null, b: ClaudeConnection) => (a?.checkedAt && (!b.checkedAt || a.checkedAt > b.checkedAt) ? a : b);

/**
 * The Claude Connection, kept current by the server's events. Clicking it opens a panel with why Claude can't sign in,
 * that new Runs wait meanwhile, and the command that signs in again; the board never signs in itself.
 */
export function ClaudeConnectionIndicator() {
  const [connection, setConnection] = useState<ClaudeConnection | null>(null);

  useEffect(() => {
    const update = (c: ClaudeConnection) => setConnection(current => fresher(current, c));
    const off = onServerEvent("claude-connection.changed", update);
    api.claudeConnection().then(update, e => console.error("Claude Connection:", e));
    return off;
  }, []);

  if (!connection) return null;
  const { condition, checkedAt, error, fixes } = connection;
  const label = condition ? CONDITION_LABELS[condition] : "Not checked";
  const lost = condition === "signed-out" || condition === "refused";

  return (
    <ConnectionIndicator
      condition={condition}
      name={lost ? `Claude ${label.toLowerCase()}` : "Claude"}
      title={`Claude Code: ${label}`}
      hint={`Claude Code: ${label}`}
      checkedAt={checkedAt}
      error={error}
      notice={lost ? "New Runs wait in the queue, and start on their own once Claude can sign in again." : null}
      fixes={fixes}
      fixesIntro="Run this in a terminal, then check again:"
      check={async () => {
        const c = await api.checkClaudeConnection();
        setConnection(current => fresher(current, c));
      }}
    />
  );
}
