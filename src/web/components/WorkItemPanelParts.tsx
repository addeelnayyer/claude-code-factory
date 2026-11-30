// The Work Item panel's live views of its Tracker: a Backlog Work Item's State picker and any Work Item's Children.
import { useEffect, useState } from "react";
import { TRACKER_NAMES } from "../../server/tracker.ts";
import { api, type AllowedState, type Children, type WorkItem } from "../api.ts";
import { Hint } from "./Hint.tsx";
import { DetailSection } from "./ds/DetailPanel.tsx";
import { focusRing } from "./ds/focus.ts";
import { CODE } from "./ds/classes.ts";
import { TypeMark } from "./ds/WorkItemType.tsx";
import { cn } from "@/lib/utils";


/**
 * Picks a Backlog Work Item's State from those its type allows (in GitHub: open, or closed as completed or as not
 * planned). A pick is saved at once and shown before the Tracker answers; if it refuses, the previous State comes back
 * with the Tracker's message.
 */
export function StatePicker({ item }: { item: WorkItem }) {
  const [state, setState] = useState(item.state);
  const [states, setStates] = useState<AllowedState[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leftBacklog, setLeftBacklog] = useState(false);

  useEffect(() => {
    let stale = false;
    api.states(item.id).then(r => !stale && setStates(r.states), e => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [item.id]);

  async function pick(next: string) {
    const previous = state;
    setState(next);
    setError(null);
    setSaving(true);
    try {
      const r = await api.changeState(item.id, next); // the board.changed event reloads the Backlog
      setLeftBacklog(r.leftBacklog);
    } catch (e) {
      setState(previous);
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-(--gap-tight) text-(length:--type-dense) text-(--text-muted)">
      <label className="flex items-center gap-(--gap)">
        State in {TRACKER_NAMES[item.tracker]}:
        <select
          value={state}
          onChange={e => void pick(e.target.value)}
          disabled={!states || saving || leftBacklog}
          className={cn(
            CODE,
            "h-(--control-height-small) rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--gap) text-(--text) disabled:opacity-(--action-disabled-opacity)",
            focusRing,
          )}
        >
          {/* Until the allowed States load, only the current one is offered. */}
          {!states?.some(s => s.name === state) && <option value={state}>{state}</option>}
          {states?.map(s => (
            <option key={s.name} value={s.name}>
              {s.name}
              {s.closed && !/^closed\b/i.test(s.name) ? " (closed)" : ""}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="text-(--error-text)">{error}</p>}
      {leftBacklog && <p className="text-(--text)">"{state}" is a closed State, so this Work Item has left the Backlog.</p>}
    </div>
  );
}

/** The Work Item's direct Children, fetched fresh from its Tracker; hidden when it has none. Key it by the Work Item. */
export function ChildList({ workItemId }: { workItemId: number }) {
  const [result, setResult] = useState<Children | { error: string } | null>(null);

  useEffect(() => {
    // Ignore answers for a Work Item that's no longer selected.
    let stale = false;
    api.children(workItemId).then(
      children => !stale && setResult(children),
      e => !stale && setResult({ error: (e as Error).message }),
    );
    return () => {
      stale = true;
    };
  }, [workItemId]);

  if (!result) return <p className="border-b border-(--border-subtle) p-(--pad-panel) text-(length:--type-dense) text-(--text-faint)">Loading Children…</p>;
  if ("error" in result)
    return (
      <p className="m-(--pad-panel) rounded-(--corner-control) bg-(--error-surface) px-(--pad-row) py-(--gap) text-(length:--type-dense) text-(--error-text)">
        Couldn't load Children: {result.error}
      </p>
    );
  const { children, summary } = result;
  if (!summary.total) return null;
  return (
    <DetailSection title={summary.total === 1 ? "Child" : "Children"} count={summary.total} hint={`${summary.closed} Closed`}>
      <ul className="flex flex-col gap-(--gap-tight)">
        {children.map(c => (
          <li key={c.id} className={cn("flex items-center gap-(--gap) text-(length:--type-dense)", c.closed && "text-(--text-faint) line-through")}>
            <TypeMark type={c.type} />
            <a
              href={c.url}
              target="_blank"
              rel="noreferrer"
              className={cn(CODE, "shrink-0 rounded-(--corner-tag) text-(--text-muted) hover:text-(--text)", focusRing)}
            >
              #{c.id} ↗
            </a>
            <Hint text={c.title}>
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
            </Hint>
            <span className={cn(CODE, "shrink-0 text-(--text-muted)")}>{c.state}</span>
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}
