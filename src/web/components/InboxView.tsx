import { useState, type CSSProperties, type ReactNode } from "react";
import { checkCleanUp, checkMove, checkRetry, type Approval, type InboxGroup } from "../../server/board.ts";
import { TRACKER_NAMES } from "../../server/tracker.ts";
import { api, type BoardWorkItem, type Bucket, type Pipeline } from "../api.ts";
import { ActionWithReason } from "./ds/ActionWithReason.tsx";
import { ApprovalRequests } from "./ds/ApprovalRequests.tsx";
import { Button } from "./ds/Button.tsx";
import { CleanUpConfirmation } from "./ds/CleanUpConfirmation.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { focusRing } from "./ds/focus.ts";
import { CODE } from "./ds/classes.ts";
import { SectionHeader } from "./ds/SectionHeader.tsx";
import { StatusPill, type Status } from "./ds/Status.tsx";
import { TypeMark, typeColour } from "./ds/WorkItemType.tsx";
import { Hint } from "./Hint.tsx";
import { useApprovalAnswers } from "./RunParts.tsx";
import { useCleanUp } from "./WorkItemPanel.tsx";

type Entry = { item: BoardWorkItem; pipeline: Pipeline; bucket: Bucket; next: Bucket | undefined };

/** What an Inbox row gets: its entry, the board, and how to act on it, hiding the row until the action settles. */
type RowProps = { entry: Entry; pipelines: Pipeline[]; onAct: (action: Promise<unknown>) => void };

/** Each Inbox group, in the order the Inbox shows them, with its header's status and the row that offers its next step. */
const GROUPS: Record<InboxGroup, { title: string; status: Status; Row: (props: RowProps) => ReactNode }> = {
  awaiting_approval: { title: "Awaiting approval", status: "run:awaiting_approval", Row: ApprovalRow },
  failed: { title: "Failed", status: "run:failed", Row: FailedRow },
  ready_to_advance: { title: "Finished — ready to advance", status: "run:finished", Row: ReadyRow },
  end_of_pipeline: { title: "Finished — end of Pipeline", status: "run:finished", Row: EndOfPipelineRow },
};

/** The Work Items whose latest Run needs something from the user, by the Inbox group the board puts them in. */
export function inboxOf(pipelines: Pipeline[]) {
  const entries: Entry[] = pipelines.flatMap(pipeline =>
    pipeline.buckets.flatMap((bucket, i) => bucket.workItems.map(item => ({ item, pipeline, bucket, next: pipeline.buckets[i + 1] }))),
  );
  return Object.entries(GROUPS).map(([group, g]) => ({ ...g, entries: entries.filter(e => e.item.inbox === group) }));
}

export const inboxCount = (pipelines: Pipeline[]) => inboxOf(pipelines).reduce((n, g) => n + g.entries.length, 0);

/** Home: the Work Items that need you, each with its next step. A row leaves as soon as you act on it. */
export function InboxView({ pipelines, error }: { pipelines: Pipeline[] | null; error: string | null }) {
  // Rows acted on, by Run, hidden until the board catches up.
  const [acted, setActed] = useState<Set<number>>(new Set());
  const [failure, setFailure] = useState<string | null>(null);
  const groups = pipelines ? inboxOf(pipelines) : [];

  /** Hides the row of Run `runId` while `action` settles; `label` names what it's for when it fails. */
  async function act(runId: number, label: string, action: Promise<unknown>) {
    setActed(a => new Set(a).add(runId));
    setFailure(null);
    try {
      await action;
    } catch (e) {
      setFailure(`${label}: ${(e as Error).message}`);
      setActed(a => new Set([...a].filter(id => id !== runId)));
    }
  }

  const visible = groups.map(g => ({ ...g, entries: g.entries.filter(e => !acted.has(e.item.run!.id)) }));
  return (
    <div className="w-full overflow-y-auto bg-(--surface) font-(family-name:--typeface-body) text-(length:--type-body) text-(--text)">
      <div className="mx-auto flex max-w-240 flex-col gap-(--gap-section) px-(--pad-section) py-(--pad-section)">
        <h1 className="border-b border-(--border-subtle) pb-(--gap-loose) text-(length:--type-heading) font-semibold">Inbox</h1>
        {(error ?? failure) && (
          <ErrorBox>{error ?? failure}</ErrorBox>
        )}
        {pipelines && visible.every(g => !g.entries.length) && (
          <div className="rounded-(--corner-panel) border border-dashed border-(--border-subtle) p-(--pad-empty) text-center text-(length:--type-dense) text-(--text-muted)">
            Nothing needs you. Work Items show up here when their Run fails, asks to use a tool, or finishes, even in a Pipeline's last
            Bucket.
          </div>
        )}
        {visible.map(
          ({ title, status, Row, entries }) =>
            entries.length > 0 && (
              <InboxSection key={title} title={title} status={status} count={entries.length}>
                {entries.map(e => (
                  <Row key={e.item.id} entry={e} pipelines={pipelines!} onAct={action => act(e.item.run!.id, `#${e.item.number}`, action)} />
                ))}
              </InboxSection>
            ),
        )}
      </div>
    </div>
  );
}

/** One of the Inbox's groups: its header (status lamp, title and count) over its rows. */
function InboxSection({ title, status, count, children }: { title: string; status: Status; count: number; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-(--corner-panel) border border-(--border-subtle) bg-(--surface-raised)">
      <SectionHeader title={title} status={status} count={count} className="bg-(--surface-sunken)" />
      <div className="divide-y divide-(--border-subtle)">{children}</div>
    </section>
  );
}

const link = `rounded-(--corner-tag) hover:underline ${focusRing}`;

/**
 * One Inbox row: its heading line, its title, what it needs and its actions to the right, and anything that opens
 * `below` it. A Work Item's row has its type's colour down its edge (`edge`).
 */
function InboxRow({ meta, title, edge, actions, below, children }: { meta: ReactNode; title: ReactNode; edge?: string; actions?: ReactNode; below?: ReactNode; children?: ReactNode }) {
  const style: CSSProperties | undefined = edge ? { boxShadow: `inset 3px 0 0 ${edge}` } : undefined;
  return (
    <div style={style}>
      <div className="flex items-start gap-(--gap-loose) py-(--pad-row) pr-(--pad-row) pl-(--gap-loose)">
        <div className="flex min-w-0 flex-1 flex-col gap-(--gap-tight)">
          <div className="flex flex-wrap items-center gap-x-(--pad-row) gap-y-(--gap-tight) text-(length:--type-label) text-(--text-muted)">{meta}</div>
          <h3 className="text-(length:--type-body) leading-snug font-semibold text-(--text)">{title}</h3>
          {children}
        </div>
        {actions && <div className="flex shrink-0 flex-col items-end gap-(--gap)">{actions}</div>}
      </div>
      {below}
    </div>
  );
}

/** What a Run last said: its last line or summary, in the alarm colour when it failed. */
function LastLine({ text, failed }: { text: string; failed: boolean }) {
  return (
    <p
      className={`${CODE} mt-(--gap-tight) line-clamp-2 rounded-(--corner-tag) bg-(--surface-scope) px-(--gap) py-(--gap-tight) ${failed ? "text-(--error-text)" : "text-(--text-muted)"}`}
    >
      {text}
    </p>
  );
}

/** Approval requests answered from their row; the row leaves once the board reloads with none left. */
function InboxApprovals({ approvals, allowlist }: { approvals: Approval[]; allowlist?: string }) {
  const answers = useApprovalAnswers();
  return (
    <div className="mt-(--gap-tight)">
      <ApprovalRequests approvals={approvals} allowlist={allowlist} {...answers} />
    </div>
  );
}

/** A Run waiting on the user: it leaves once every request is answered. */
function ApprovalRow({ entry }: RowProps) {
  return (
    <EntryRow entry={entry}>
      <InboxApprovals approvals={entry.item.run!.approvals} />
    </EntryRow>
  );
}

function FailedRow({ entry, pipelines, onAct }: RowProps) {
  const { item, bucket } = entry;
  const reason = checkRetry(pipelines, item.id);
  return (
    <SummaryRow entry={entry} failed>
      <ActionWithReason reason={reason}>
        <Button variant="primary" onClick={() => onAct(api.retry(item.id))} disabled={!!reason}>
          Retry {bucket.name}
        </Button>
      </ActionWithReason>
    </SummaryRow>
  );
}

/** A Run that finished but couldn't advance on its own, so the user moves it on once the next Bucket can take it. */
function ReadyRow({ entry, pipelines, onAct }: RowProps) {
  const { item } = entry;
  const next = entry.next!; // only the last Bucket has none, and its Runs are at the end of the Pipeline
  const reason = checkMove(pipelines, item, next.id);
  return (
    <SummaryRow entry={entry}>
      <ActionWithReason reason={reason}>
        <Button variant="primary" onClick={() => onAct(api.moveWorkItem(item.id, next.id))} disabled={!!reason}>
          Run {next.name} →
        </Button>
      </ActionWithReason>
    </SummaryRow>
  );
}

/**
 * A Run that finished in its Pipeline's last Bucket: Clean Up the Work Item, confirming any work that would be lost, or
 * Dismiss the Run, keeping the Work Item in that Bucket.
 */
function EndOfPipelineRow({ entry, pipelines, onAct }: RowProps) {
  const { item } = entry;
  const [confirming, setConfirming] = useState(false);
  const reason = checkCleanUp(pipelines, item.id);
  return (
    <SummaryRow
      entry={entry}
      below={confirming && <InboxCleanUp item={item} onCancel={() => setConfirming(false)} onAct={onAct} />}
    >
      <ActionWithReason reason={reason}>
        <Button variant="primary" onClick={() => setConfirming(true)} disabled={!!reason || confirming || item.cleaningUp}>
          Clean Up
        </Button>
      </ActionWithReason>
      <Hint text="Take it out of the Inbox, keeping it in this Bucket">
        <Button variant="ghost" onClick={() => onAct(api.dismiss(item.run!.id))} disabled={confirming || item.cleaningUp}>
          Dismiss
        </Button>
      </Hint>
    </SummaryRow>
  );
}

/** Clean Up's inline confirmation under an end-of-Pipeline row; confirming it hides the row until the Clean Up settles. */
function InboxCleanUp({ item, onCancel, onAct }: { item: BoardWorkItem; onCancel: () => void; onAct: (action: Promise<unknown>) => void }) {
  const cleanUp = useCleanUp(item.id, confirmed => {
    const done = api.cleanUp(item.id, confirmed);
    onAct(done);
    return done;
  });
  return (
    <CleanUpConfirmation
      number={item.number}
      trackerName={TRACKER_NAMES[item.tracker]}
      outOfScope={!!item.outOfScope}
      losses={cleanUp.losses}
      busy={cleanUp.busy}
      error={cleanUp.error}
      onConfirm={cleanUp.confirm}
      onCancel={onCancel}
      className="border-t border-(--border-subtle)"
    />
  );
}

/** A row showing the entry and what its Run last said, with its actions. */
function SummaryRow({ entry, failed = false, below, children }: { entry: Entry; failed?: boolean; below?: ReactNode; children: ReactNode }) {
  const { lastLine } = entry.item.run!;
  return (
    <EntryRow entry={entry} actions={children} below={below}>
      {lastLine && <LastLine text={lastLine} failed={failed} />}
    </EntryRow>
  );
}

/** A Work Item's row: its type mark, `#number ↗` Tracker link, "Pipeline › Bucket" and status pill over its title. */
function EntryRow({ entry: { item, pipeline, bucket }, actions, below, children }: { entry: Entry; actions?: ReactNode; below?: ReactNode; children?: ReactNode }) {
  return (
    <InboxRow
      edge={typeColour(item.type)}
      meta={
        <>
          <TypeMark type={item.type} />
          <a href={item.url} target="_blank" rel="noreferrer" className={`${link} ${CODE} font-semibold text-(--text)`}>
            #{item.number} ↗
          </a>
          <span className={CODE}>
            {pipeline.name} <span className="text-(--text-faint)">›</span> {bucket.name}
          </span>
          <StatusPill status={`run:${item.run!.status}`} className="ml-auto" />
        </>
      }
      title={item.title}
      actions={actions}
      below={below}
    >
      {children}
    </InboxRow>
  );
}
