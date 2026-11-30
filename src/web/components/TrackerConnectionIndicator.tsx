import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CONDITION_LABELS, type ConnectionCondition } from "../../server/tracker-connection.ts";
import { TRACKER_NAMES, type Tracker } from "../../server/tracker.ts";
import { api, onServerEvent, type TrackerConnection } from "../api.ts";
import { Button } from "./ds/Button.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { focusRing } from "./ds/focus.ts";
import { Lamp } from "./ds/Status.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.tsx";
import { Hint } from "./Hint.tsx";
import { cn } from "@/lib/utils";

const SOURCES = { az: "through az", gh: "through gh", pat: "through the Keychain PAT" } as const;
/** How the Nav names each Tracker, where there's little room. */
const SHORT_NAMES: Record<Tracker, string> = { ado: "ADO", github: "GitHub" };

/** Each Tracker's latest connection, as an event or a listing found it. */
type Latest = Partial<Record<Tracker, TrackerConnection>>;

/** Keeps whichever of the two readings was checked later; a listing may predate an event that overtook it. */
const fresher = (a: TrackerConnection | undefined, b: TrackerConnection) => (a?.checkedAt && (!b.checkedAt || a.checkedAt > b.checkedAt) ? a : b);
const withConnection = (latest: Latest, c: TrackerConnection): Latest => ({ ...latest, [c.tracker]: fresher(latest[c.tracker], c) });

/**
 * The configured Trackers' Tracker Connections, in the server's order, kept current by its events; empty until they're
 * known. Listed again whenever the board changes, as saving Settings does, so a Tracker turned on or off shows or goes.
 * `update` puts a fresher one in place.
 */
export function useTrackerConnections() {
  const [configured, setConfigured] = useState<Tracker[]>([]);
  const [latest, setLatest] = useState<Latest>({});
  useEffect(() => {
    const list = () =>
      api.trackerConnections().then(
        listed => {
          setConfigured(listed.map(c => c.tracker));
          setLatest(current => listed.reduce(withConnection, current));
        },
        e => console.error("Tracker Connection:", e),
      );
    const offConnection = onServerEvent("tracker-connection.changed", c => setLatest(current => withConnection(current, c)));
    const offBoard = onServerEvent("board.changed", () => void list());
    void list();
    return () => {
      offConnection();
      offBoard();
    };
  }, []);
  const update = useCallback((c: TrackerConnection) => setLatest(current => withConnection(current, c)), []);
  const connections = configured.flatMap(t => latest[t] ?? []);
  return [connections, update] as const;
}

/** One indicator per configured Tracker, each kept current by the server's events. */
export function TrackerConnectionIndicators() {
  const [connections, update] = useTrackerConnections();
  if (!connections.length) return null;
  return (
    <>
      {connections.map(c => (
        <TrackerConnectionIndicator key={c.tracker} connection={c} onChecked={update} />
      ))}
    </>
  );
}

/**
 * One Tracker's Tracker Connection. Clicking it opens a panel with the last error and the commands that fix it; the board
 * never signs in itself.
 */
function TrackerConnectionIndicator({ connection, onChecked }: { connection: TrackerConnection; onChecked: (c: TrackerConnection) => void }) {
  const { tracker, condition, source, checkedAt, error, fixes } = connection;
  const label = condition ? CONDITION_LABELS[condition] : "Not checked";
  return (
    <ConnectionIndicator
      condition={condition}
      name={condition === "connected" ? SHORT_NAMES[tracker] : `${SHORT_NAMES[tracker]} ${label.toLowerCase()}`}
      title={
        <>
          {TRACKER_NAMES[tracker]}: {label}
          {condition === "connected" && source && <span className="font-normal text-(--text-muted)"> {SOURCES[source]}</span>}
        </>
      }
      hint={`${TRACKER_NAMES[tracker]}: ${label}`}
      checkedAt={checkedAt}
      error={error}
      fixes={fixes}
      fixesIntro={fixes.length > 1 ? "Run one of these in a terminal, then check again:" : "Run this in a terminal, then check again:"}
      check={async () => onChecked(await api.checkConnection(tracker))}
    />
  );
}

/**
 * A Claude or Tracker Connection in the Nav: its lamp and `name` ("ADO", "Claude signed out"), which in the rail is only
 * the lamp, the name still read out. Clicking it opens a panel with `title`, when it was checked, any error, `notice`, the
 * commands that fix it, and Check again, which runs `check`.
 */
export function ConnectionIndicator({
  condition,
  name,
  title,
  hint,
  checkedAt,
  error,
  notice,
  fixes,
  fixesIntro,
  check,
}: {
  condition: ConnectionCondition | null;
  name: string;
  title: ReactNode;
  hint: string;
  checkedAt: string | null;
  error: string | null;
  notice?: string | null;
  fixes: string[];
  fixesIntro: string;
  check: () => Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  async function checkAgain() {
    setChecking(true);
    setCheckError(null);
    try {
      await check();
    } catch (e) {
      setCheckError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }

  const checked = checkedAt ? `Checked ${new Date(checkedAt).toLocaleString()}` : "Not checked yet";
  return (
    <Popover>
      <Hint text={`${hint}\n${checked}`}>
        <PopoverTrigger
          className={cn(
            "flex h-(--control-height-small) shrink-0 items-center gap-(--gap-tight) rounded-(--corner-control) px-(--gap-tight) text-(length:--type-label) font-semibold whitespace-nowrap text-(--text-muted)",
            "hover:bg-(--action-ghost-hover) hover:text-(--text) aria-expanded:bg-(--action-ghost-hover) aria-expanded:text-(--text) rail:size-(--control-height-small) rail:justify-center rail:px-0",
            focusRing,
          )}
        >
          <Lamp status={`connection:${condition ?? "unchecked"}`} />
          <span className="rail:sr-only">{name}</span>
        </PopoverTrigger>
      </Hint>
      <PopoverContent
        side="right"
        className="w-80 space-y-(--gap-loose) border-(--border-subtle) bg-(--surface-overlay) p-(--pad-panel) text-(length:--type-dense) text-(--text)"
      >
        <div>
          <div className="text-(length:--type-body) font-semibold">{title}</div>
          <div className="font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-faint)">{checked}</div>
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
        {notice && <div className="text-(--text-muted)">{notice}</div>}
        {fixes.length > 0 && (
          <div className="space-y-(--gap)">
            <div className="text-(--text-muted)">{fixesIntro}</div>
            {fixes.map(command => (
              <FixCommand key={command} command={command} />
            ))}
          </div>
        )}
        {checkError && <ErrorBox>{checkError}</ErrorBox>}
        <Button onClick={checkAgain} pending={checking}>
          {checking ? "Checking…" : "Check again"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** A command that fixes a connection, to copy and run in a terminal; Copy shows "Copied" for a moment. */
function FixCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(command);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="flex items-center gap-(--gap)">
      <code className="min-w-0 flex-1 rounded-(--corner-control) bg-(--surface-scope) px-(--gap) py-(--gap-tight) font-(family-name:--typeface-code) text-(length:--type-mono) break-all text-(--text)">
        {command}
      </code>
      <Button size="small" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
