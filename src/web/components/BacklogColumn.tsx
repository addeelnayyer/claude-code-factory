import { useCallback, useEffect, useRef, useState } from "react";
import { fromLocalDay } from "../../server/settings.ts";
import { TRACKER_NAMES } from "../../server/tracker.ts";
import { api, onServerEvent, type ResolvedCutoff, type Backlog, type BacklogFilter, type BacklogOrder, type BacklogWorkItem, type Pipeline } from "../api.ts";
import { arrivalsLabel } from "../arrivals-state.ts";
import { browserStorage as storage, isActive, remember, rememberOrder, restore, restoreOrder } from "../backlog-filter.ts";
import { useRangeTicking } from "../range-ticks.ts";
import { MultiSelect, toggled } from "./MultiSelect.tsx";
import { paperOf, WorkItemCard } from "./WorkItemCard.tsx";
import { Button } from "./ds/Button.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { focusRing } from "./ds/focus.ts";
import { Hint } from "./Hint.tsx";

let refreshedThisSession = false;

/**
 * The Backlog panel: search, filters and the cards of Work Items not yet in a Pipeline, which can be picked to Line Up for
 * one of `pipelines`. While Arrivals are pending, its header has a button to `onShowArrivals`.
 */
export function BacklogColumn(props: { pipelines: Pipeline[]; onError: (message: string) => void; arrivalCount: number; onShowArrivals: () => void }) {
  const { pipelines, onError, arrivalCount, onShowArrivals } = props;
  const [filter, setFilter] = useState<BacklogFilter>(() => restore(storage));
  const [order, setOrder] = useState<BacklogOrder>(() => restoreOrder(storage));
  const [backlog, setBacklog] = useState<Backlog | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const pick = useRangeTicking(setPicked);

  const latest = useRef(0);
  const load = useCallback(() => {
    const request = ++latest.current;
    // Ignore answers to filters the user has already moved past.
    const current = () => request === latest.current;
    api.backlog({ ...filter, order }).then(
      b => {
        if (!current()) return;
        setBacklog(b);
        // Only the Work Items still shown stay picked.
        setPicked(p => (p.size ? new Set(b.workItems.filter(w => p.has(w.id)).map(w => w.id)) : p));
        // Follow the server in dropping a value the options no longer offer, e.g. after switching project, a refresh or
        // changing Settings. Search keeps what's typed, which may be ahead of this answer.
        setFilter(f => {
          const applied = { ...b.filter, q: f.q };
          return sameFilter(f, applied) ? f : applied;
        });
      },
      e => current() && setError(e.message),
    );
  }, [filter, order]);

  // Every change is remembered, including values dropped to follow the server above.
  useEffect(() => remember(storage, filter), [filter]);
  useEffect(() => rememberOrder(storage, order), [order]);

  // Typing in search waits for a pause; other filter changes load at once.
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) return load();
    typing.current = false;
    const timer = setTimeout(load, 200);
    return () => clearTimeout(timer);
  }, [load]);
  useEffect(() => onServerEvent("backlog.refreshed", load), [load]);
  useEffect(() => onServerEvent("board.changed", load), [load]); // Work Items leave the Backlog when placed

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      // The backlog.refreshed event reloads the list. A Tracker that couldn't be reached leaves its Work Items as they were.
      const { failures } = await api.refreshBacklog();
      if (failures.length) setError(failures.map(f => `Couldn't refresh ${TRACKER_NAMES[f.tracker]}: ${f.error}`).join("\n"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Pull fresh Work Items from the Trackers once each time the app is opened.
  useEffect(() => {
    if (refreshedThisSession) return;
    refreshedThisSession = true;
    void refresh();
  }, [refresh]);

  const set = (key: keyof BacklogFilter, value: string | string[] | undefined) => setFilter(f => ({ ...f, [key]: orNone(value) }));
  const clear = () => setFilter({});
  const filterActive = isActive(filter);
  const facets = backlog?.facets;

  return (
    <section
      aria-label="Backlog"
      className="flex w-96 shrink-0 flex-col overflow-hidden rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface)"
    >
      <header className="space-y-(--gap) border-b border-(--border-subtle) p-(--pad-row)">
        <div className="flex flex-wrap items-center gap-(--gap)">
          <h2 className="text-(length:--type-heading) font-semibold text-(--text)">Backlog</h2>
          <span className="font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-muted)">{backlog?.workItems.length ?? "…"}</span>
          <div className="ml-auto flex items-center gap-(--gap)">
            {arrivalCount > 0 && (
              <Button onClick={onShowArrivals} size="small">
                {arrivalsLabel(arrivalCount)}
              </Button>
            )}
            {filterActive && (
              <Button onClick={clear} variant="ghost" size="small">
                Clear filters
              </Button>
            )}
            <Button onClick={refresh} disabled={refreshing} size="small">
              {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
          </div>
        </div>
        {backlog?.creationCutoff && (
          <Hint text="Change the Creation Cutoff in Settings">
            <a href="#/settings" className={`block text-(length:--type-label) text-(--text-muted) hover:text-(--text) ${focusRing}`}>
              {cutoffNote(backlog.creationCutoff)} · <span className="underline">Settings</span>
            </a>
          </Hint>
        )}
        <input
          type="search"
          placeholder="Search title or #id"
          value={filter.q ?? ""}
          onChange={e => {
            typing.current = true;
            set("q", e.target.value);
          }}
          className={`${CONTROL} w-full px-(--gap) text-(length:--type-dense)`}
        />
        {facets && facets.types.length > 0 && (
          <div className="flex flex-wrap gap-(--gap-tight)">
            {facets.types.map(t => {
              const on = filter.types?.includes(t) ?? false;
              return (
                <button
                  key={t}
                  aria-pressed={on}
                  onClick={() => set("types", toggled(facets.types, filter.types ?? [], t))}
                  className={`flex h-(--control-height-small) items-center gap-(--gap) rounded-(--corner-control) border px-(--gap) text-(length:--type-label) ${focusRing} ${
                    on
                      ? "border-(--border-strong) bg-(--selection-fill) font-semibold text-(--text)"
                      : "border-(--border-subtle) text-(--text-muted) hover:text-(--text)"
                  }`}
                >
                  <span aria-hidden className={`h-(--mark-height) w-(--mark-width) rounded-(--corner-tag) ${paperOf(t).holder}`} />
                  {t}
                </button>
              );
            })}
          </div>
        )}
        {facets && (
          <div className="grid grid-cols-2 gap-(--gap-tight)">
            <FacetSelect label="Project" value={filter.project} options={facets.projects} onChange={v => set("project", v)} />
            <FacetSelect label="Tag" value={filter.tag} options={facets.tags} onChange={v => set("tag", v)} />
            <FacetSelect label="Sprint" value={filter.sprint} options={facets.sprints} onChange={v => set("sprint", v)} />
            <MultiSelect label="State" selected={filter.state ?? []} options={facets.states} onChange={v => set("state", v)} triggerClassName={facetLook} />
            <FacetSelect label="Lined Up" all="Lined Up or not" value={filter.linedUp} options={facets.linedUp} onChange={v => set("linedUp", v)} />
            <select aria-label="Order" value={order} onChange={e => setOrder(e.target.value as BacklogOrder)} className={facetLook(false)}>
              <option value="oldest">Oldest first</option>
              <option value="newest">Newest first</option>
            </select>
          </div>
        )}
        {backlog && picked.size > 0 && (
          <LineUpBar items={backlog.workItems.filter(w => picked.has(w.id))} pipelines={pipelines} onDone={() => setPicked(new Set())} onError={onError} />
        )}
        {error && (
          <ErrorBox className="whitespace-pre-line">{error}</ErrorBox>
        )}
      </header>
      <div className="flex-1 space-y-(--gap) overflow-y-auto bg-(--surface-sunken) p-(--pad-row) pr-(--pad-panel)">
        {backlog?.workItems.map(item => (
          <WorkItemCard
            key={item.id}
            item={item}
            showBlocked
            checked={picked.has(item.id)}
            onCheck={click =>
              pick(
                backlog.workItems.map(w => w.id),
                item.id,
                click.shiftKey,
              )
            }
          />
        ))}
        {backlog && backlog.workItems.length === 0 && (
          <div className="space-y-(--gap) p-(--pad-section) text-center text-(length:--type-dense) text-(--text-muted)">
            <p>{filterActive ? "No Work Items match these filters." : "No Work Items. Check Settings, then refresh."}</p>
            {filterActive && <Button onClick={clear}>Clear filters</Button>}
          </div>
        )}
      </div>
    </section>
  );
}

/** Says which Work Items the Creation Cutoff lets into the Backlog. */
function cutoffNote(cutoff: ResolvedCutoff) {
  if (cutoff.kind === "last") return `Created in the last ${cutoff.days} days`;
  return `Created since ${fromLocalDay(cutoff.earliest).toLocaleDateString(undefined, { dateStyle: "medium" })}`;
}

// Kept unchanged when equal, since a new filter object loads the Backlog again.
const sameFilter = (a: BacklogFilter, b: BacklogFilter) =>
  (Object.keys({ ...a, ...b }) as (keyof BacklogFilter)[]).every(k => JSON.stringify(a[k]) === JSON.stringify(b[k]));

// Nothing chosen ("" or []) means no filter.
const orNone = <T extends string | string[]>(value: T | undefined) => (value?.length ? value : undefined);

/**
 * Lines Up the picked Work Items for a Pipeline in their project, or clears it. Every picked Work Item must be in the same
 * project of the same Tracker (a GitHub project is a repository), as a Pipeline works in one.
 */
function LineUpBar(props: { items: BacklogWorkItem[]; pipelines: Pipeline[]; onDone: () => void; onError: (message: string) => void }) {
  const { items, pipelines, onDone, onError } = props;
  // A Pipeline works in one project of one Tracker, whose names are compared in any case.
  const projectKey = (w: Pick<Pipeline, "tracker" | "project">) => `${w.tracker}:${w.project.toLowerCase()}`;
  const projects = new Set(items.map(projectKey));
  const offered = pipelines.filter(p => projects.has(projectKey(p)));
  const [pipelineId, setPipelineId] = useState<number | null>(null);
  const chosen = offered.some(p => p.id === pipelineId) ? pipelineId : (offered[0]?.id ?? null);
  const [busy, setBusy] = useState(false);

  async function save(id: number | null) {
    setBusy(true);
    try {
      await api.lineUp({ workItemIds: items.map(w => w.id), pipelineId: id }); // board.changed reloads the Backlog
      onDone();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const count = `${items.length} picked`;
  if (projects.size > 1) return <p className="text-(length:--type-label) text-(--text)">{count}. Pick Work Items from one project to Line Up.</p>;
  return (
    <div className="flex items-center gap-(--gap) rounded-(--corner-control) border border-(--border-strong) bg-(--selection-fill) p-(--gap-tight) pl-(--gap) text-(length:--type-label)">
      <span className="font-(family-name:--typeface-code) text-(--text)">{count}</span>
      {offered.length ? (
        <>
          <select
            aria-label="Pipeline to Line Up for"
            value={chosen ?? ""}
            onChange={e => setPipelineId(Number(e.target.value))}
            className={`${CONTROL} min-w-0 flex-1 px-(--gap-tight) text-(length:--type-label)`}
          >
            {offered.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <Button disabled={busy || chosen === null} onClick={() => save(chosen)} variant="primary" size="small">
            Line Up
          </Button>
        </>
      ) : (
        <span className="flex-1 text-(--text-muted)">No Pipeline works in {items[0]!.project}.</span>
      )}
      {items.some(w => w.linedUp) && (
        <Button disabled={busy} onClick={() => save(null)} size="small">
          Clear
        </Button>
      )}
    </div>
  );
}

/** A field's box on the Backlog. */
const CONTROL = `h-(--row-height) rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) text-(--text) placeholder:text-(--text-faint) ${focusRing}`;

/** A filter's look: a stronger border and brighter text once it narrows the Backlog. Neutral, never amber (ADR 0015). */
const facetLook = (chosen: boolean) =>
  `h-(--control-height-small) min-w-0 rounded-(--corner-control) border bg-(--surface-sunken) px-(--gap-tight) text-(length:--type-label) ${focusRing} ${
    chosen ? "border-(--border-strong) text-(--text)" : "border-(--border-subtle) text-(--text-muted)"
  }`;

function FacetSelect(props: { label: string; all?: string; value?: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <select aria-label={props.label} value={props.value ?? ""} onChange={e => props.onChange(e.target.value)} className={facetLook(!!props.value)}>
      <option value="">{props.all ?? `All ${props.label.toLowerCase()}s`}</option>
      {props.options.map(o => (
        <option key={o}>{o}</option>
      ))}
    </select>
  );
}
