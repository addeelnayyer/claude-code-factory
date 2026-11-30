import { useEffect, useMemo, useRef, useState } from "react";
import { blockedMoveQuestion, checkMove } from "../../server/board.ts";
import { api, type Pipeline, type RepoBinding, type WorkItem } from "../api.ts";
import { browserStorage as storage } from "../backlog-filter.ts";
import { BoardContext } from "../board-state.ts";
import { remember, rememberCollapsed, restore, restoreCollapsed, showPipelines } from "../pipeline-view.ts";
import { BacklogColumn } from "./BacklogColumn.tsx";
import { Field } from "./form.tsx";
import { RepoBindingSelect } from "./RepoBindingSelect.tsx";
import { PipelineRow } from "./PipelineRow.tsx";
import { WorkItemPanel } from "./WorkItemPanel.tsx";
import { Button } from "./ds/Button.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { focusRing } from "./ds/focus.ts";
import { Hint } from "./Hint.tsx";
import { useConfirm, type ConfirmQuestion } from "./ds/Confirm.tsx";

/**
 * The Backlog on the left, each Pipeline as a collapsible swimlane of its Buckets (ADR 0012), and the Detail panel for the selected Work Item. Once the board
 * has loaded, `open` selects a Work Item and `jumpTo` scrolls to a Pipeline, then each calls `onOpened`.
 */
export function PipelineBoard(props: {
  pipelines: Pipeline[] | null;
  error: string | null;
  open?: number;
  jumpTo?: number;
  onOpened?: () => void;
  arrivalCount: number;
  onShowArrivals: () => void;
}) {
  const { pipelines, error, open, jumpTo, onOpened, arrivalCount, onShowArrivals } = props;
  const [dragging, setDragging] = useState<WorkItem | null>(null);
  const [selected, select] = useState<WorkItem | null>(null);
  useEffect(() => {
    if (open === undefined || !pipelines) return;
    const item = pipelines
      .flatMap(p => p.buckets)
      .flatMap(b => b.workItems)
      .find(w => w.id === open);
    if (item) select(item);
    onOpened?.();
  }, [open, pipelines, onOpened]);
  const [creating, setCreating] = useState(false);
  const [workInProgressOnly, setWorkInProgressOnly] = useState(() => restore(storage));
  useEffect(() => remember(storage, workInProgressOnly), [workInProgressOnly]);
  // Pipelines created, copied or jumped to this visit stay shown even when not Work in Progress, until the user leaves the board.
  const [kept, setKept] = useState<ReadonlySet<number>>(() => new Set());
  const keep = (id: number) => setKept(k => (k.has(id) ? k : new Set(k).add(id)));
  // The swimlanes this viewer folded, kept in browser storage; with none readable, every swimlane shows expanded.
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(() => restoreCollapsed(storage));
  useEffect(() => rememberCollapsed(storage, collapsed), [collapsed]);
  const collapse = (id: number, folded: boolean) =>
    setCollapsed(c => {
      if (c.has(id) === folded) return c;
      const next = new Set(c);
      if (folded) next.add(id);
      else next.delete(id);
      return next;
    });
  useEffect(() => {
    if (jumpTo === undefined || !pipelines) return;
    keep(jumpTo);
    collapse(jumpTo, false);
    // Once it has rendered.
    setTimeout(() => document.getElementById(`pipeline-${jumpTo}`)?.scrollIntoView({ behavior: "smooth" }));
    onOpened?.();
  }, [jumpTo, pipelines, onOpened]);
  const { shown, hidden } = showPipelines(pipelines ?? [], workInProgressOnly, kept);
  const banner = useErrorBanner();
  const [ask, confirmation] = useConfirm();
  // A stable value, so the cards re-render only when the drag or selection changes.
  const interaction = useMemo(() => ({ dragging, setDragging, selected, select }), [dragging, selected]);

  /**
   * Moves the Work Item, or explains why it can't move. The server checks the same rules. A Blocked Work Item enters a
   * Pipeline only once the user confirms.
   */
  async function move(item: WorkItem, bucketId: number) {
    if (pipelines) {
      const refusal = checkMove(pipelines, item, bucketId);
      if (refusal) return banner.show(refusal);
      const question = blockedMoveQuestion(pipelines, item);
      if (question && !(await ask(blockedMove(question)))) return;
    }
    try {
      await api.moveWorkItem(item.id, bucketId); // the board.changed event reloads the board
    } catch (e) {
      banner.show((e as Error).message);
    }
  }

  const retry = (item: WorkItem) => api.retry(item.id).catch(e => banner.show((e as Error).message));
  /** Resolves to whether the server accepted the Stop. */
  const stop = (item: WorkItem) =>
    api.stop(item.id).then(
      () => true,
      e => (banner.show((e as Error).message), false),
    );

  return (
    <BoardContext.Provider value={interaction}>
      <div className="flex min-w-0 flex-1 bg-(--surface-sunken) font-(family-name:--typeface-body) text-(--text)">
        <div className="flex min-w-0 flex-1 gap-(--gap-loose) p-(--pad-panel)">
          <BacklogColumn pipelines={pipelines ?? []} onError={banner.show} arrivalCount={arrivalCount} onShowArrivals={onShowArrivals} />
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface)">
            <div className="flex flex-wrap items-center gap-(--gap) border-b border-(--border-subtle) px-(--pad-panel) py-(--pad-row)">
              <h1 className="mr-auto text-(length:--type-heading) font-semibold text-(--text)">Pipelines</h1>
              <Hint text={workInProgressOnly ? "Show every Pipeline" : "Show only Work in Progress Pipelines"}>
                <Button
                  onClick={() => setWorkInProgressOnly(on => !on)}
                  aria-pressed={workInProgressOnly}
                  className={workInProgressOnly ? "border-(--border-strong) bg-(--selection-fill)" : undefined}
                >
                  Work in Progress only
                  {workInProgressOnly && hidden > 0 && ` · ${hidden} hidden`}
                </Button>
              </Hint>
              {!creating && <Button onClick={() => setCreating(true)}>New Pipeline</Button>}
            </div>
            {/* The swimlanes scroll under their own sticky headers. */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              {error && <ErrorBox className="m-(--pad-panel)">{error}</ErrorBox>}
              {creating && (
                <NewPipelineForm
                  onCreated={id => {
                    keep(id);
                    setCreating(false);
                  }}
                  onCancel={() => setCreating(false)}
                />
              )}
              {shown.map(p => (
                <PipelineRow
                  key={p.id}
                  pipeline={p}
                  pipelines={pipelines ?? []}
                  collapsed={collapsed.has(p.id)}
                  onCollapse={folded => collapse(p.id, folded)}
                  onMove={move}
                  onError={banner.show}
                  onCopied={keep}
                />
              ))}
              {pipelines?.length === 0 && !creating && (
                <p className={EMPTY}>No Pipelines yet. Create one for a Repo Binding, add Prompt Buckets and Status Buckets, then drag Work Items into it.</p>
              )}
              {!!pipelines?.length && !shown.length && !creating && (
                <p className={EMPTY}>
                  No Pipeline is Work in Progress.{" "}
                  <button onClick={() => setWorkInProgressOnly(false)} className={`underline hover:text-(--text) ${focusRing}`}>
                    Show all
                  </button>
                </p>
              )}
            </div>
          </div>
        </div>
        {selected && pipelines && (
          <WorkItemPanel key={selected.id} item={selected} pipelines={pipelines} onMove={move} onRetry={retry} onStop={stop} onClose={() => select(null)} />
        )}
      </div>
      {banner.message && (
        <div
          role="alert"
          className="fixed bottom-(--toast-offset) left-1/2 z-50 max-w-md -translate-x-1/2 rounded-(--corner-panel) border border-l-4 border-(--border-subtle) border-l-(--error-text) bg-(--surface-overlay) px-(--pad-panel) py-(--gap) text-(length:--type-body) text-(--text) shadow-2xl shadow-black/60"
        >
          {banner.message}
        </div>
      )}
      {confirmation}
    </BoardContext.Provider>
  );
}

const EMPTY =
  "m-(--pad-panel) rounded-(--corner-panel) border border-dashed border-(--border-subtle) p-(--pad-empty) text-center text-(length:--type-dense) text-(--text-muted)";

/** The blocked move's question as a Confirm: its last paragraph is what it asks, the paragraphs before say why. */
function blockedMove(question: string): ConfirmQuestion {
  const split = question.lastIndexOf("\n\n");
  return {
    question: question.slice(split + 2),
    detail: question.slice(0, split),
    action: "Move anyway",
    variant: "primary",
  };
}

/** A short-lived message at the bottom of the board, e.g. why a drop was refused. */
function useErrorBanner() {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    message,
    show(text: string) {
      clearTimeout(timer.current);
      setMessage(text);
      timer.current = setTimeout(() => setMessage(null), 5000);
    },
  };
}

function NewPipelineForm({ onCreated, onCancel }: { onCreated: (id: number) => void; onCancel: () => void }) {
  const [bindings, setBindings] = useState<RepoBinding[] | null>(null);
  const [name, setName] = useState("");
  const [repoBindingId, setRepoBindingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.repoBindings().then(
      b => {
        setBindings(b);
        setRepoBindingId(b[0]?.id ?? null);
      },
      e => setError((e as Error).message),
    );
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (repoBindingId === null) return;
    try {
      const { id } = await api.createPipeline({ name, repoBindingId });
      onCreated(id);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form
      onSubmit={save}
      className="m-(--pad-panel) flex flex-wrap items-end gap-(--gap-group) rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-raised) p-(--pad-panel)"
    >
      <div className="min-w-48 flex-1">
        <Field label="Name">
          <input
            autoFocus
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Features"
            className={`mt-(--gap-tight) h-(--row-height) w-full rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--gap) text-(length:--type-dense) text-(--text) placeholder:text-(--text-faint) ${focusRing}`}
          />
        </Field>
      </div>
      <div className="min-w-48 flex-1">
        <Field label="Repo Binding">
          <RepoBindingSelect
            bindings={bindings}
            value={repoBindingId}
            onChange={setRepoBindingId}
            className="mt-(--gap-tight) w-full px-(--gap) text-(length:--type-dense)"
          />
        </Field>
      </div>
      <Button type="submit" disabled={repoBindingId === null} variant="primary">
        Create
      </Button>
      <Button onClick={onCancel} variant="ghost">
        Cancel
      </Button>
      {bindings?.length === 0 && (
        <p className="w-full text-(length:--type-dense) text-(--text)">
          Add a{" "}
          <a href="#/repo-bindings" className={`underline ${focusRing}`}>
            Repo Binding
          </a>{" "}
          first. Each Pipeline works in one repo.
        </p>
      )}
      {error && <p className="w-full text-(length:--type-dense) text-(--error-text)">{error}</p>}
    </form>
  );
}
