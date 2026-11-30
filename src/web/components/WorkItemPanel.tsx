import { useEffect, useState } from "react";
import { checkCleanUp, checkMove, checkRetry, needsRetry, placementOf, STARTED_STATUSES } from "../../server/board.ts";
import { api, type BoardWorkItem, type Pipeline, type WorkItem, type WorktreeChanges } from "../api.ts";
import { ChildList, StatePicker } from "./WorkItemPanelParts.tsx";
import { useApprovalAnswers } from "./RunParts.tsx";
import { TRACKER_NAMES } from "../../server/tracker.ts";
import { focusStrip, TRACKER_MARKS } from "./WorkItemCard.tsx";
import { ActionWithReason } from "./ds/ActionWithReason.tsx";
import { ApprovalRequests } from "./ds/ApprovalRequests.tsx";
import { Button } from "./ds/Button.tsx";
import { CODE } from "./ds/classes.ts";
import { CleanUpConfirmation } from "./ds/CleanUpConfirmation.tsx";
import { useConfirm } from "./ds/Confirm.tsx";
import { DetailPanel, DetailSection } from "./ds/DetailPanel.tsx";
import { ErrorBox } from "./ds/ErrorBox.tsx";
import { StatusPill } from "./ds/Status.tsx";
import { RunHistory } from "./ds/Transcript.tsx";
import { TypeMark } from "./ds/WorkItemType.tsx";
import { cn } from "@/lib/utils";


/**
 * One Work Item in the Detail panel (ADR 0013), docked beside the board, which stays usable: where it is, its Run's
 * status and what can be done with it in the header, then any Approval requests waiting on the user, its details,
 * anything a stopped Run left uncommitted, its Children, and its Runs with the live Transcript last. It's a `dialog`
 * named by the Work Item's title. Opening it moves focus onto it, and closing it hands focus back to the Work Item's strip.
 */
export function WorkItemPanel(props: {
  item: WorkItem;
  pipelines: Pipeline[];
  onMove: (item: WorkItem, bucketId: number) => void;
  onRetry: (item: WorkItem) => void;
  /** Resolves to whether the server accepted the Stop. */
  onStop: (item: WorkItem) => Promise<boolean>;
  onClose: () => void;
}) {
  const placement = placementOf(props.pipelines, props.item.id);
  const bucket = placement?.pipeline.buckets[placement.index];
  const next = placement?.pipeline.buckets[placement.index + 1];
  // Prefer the board's copy, which follows refreshes.
  const item: WorkItem & Partial<BoardWorkItem> = bucket?.workItems.find(w => w.id === props.item.id) ?? props.item;
  const blocked = next ? checkMove(props.pipelines, item, next.id) : null;
  const retryable = needsRetry(item.run?.status) && !checkRetry(props.pipelines, item.id);
  const cleanUpBlocked = placement ? checkCleanUp(props.pipelines, item.id) : null;
  const [confirmingCleanUp, setConfirmingCleanUp] = useState(false);
  const answers = useApprovalAnswers();

  return (
    <DetailPanel
      role="dialog"
      autoFocus
      onClose={props.onClose}
      returnFocus={() => focusStrip(item.id)}
      identity={
        <span className="flex min-w-0 items-center gap-(--gap)">
          <TypeMark type={item.type} />
          <span className="shrink-0 text-(--text)">#{item.number}</span>
          <span className="shrink-0">· {TRACKER_MARKS[item.tracker]} ·</span>
          {placement && bucket ? (
            <span className="truncate">
              {placement.pipeline.name} <span className="text-(--text-faint)">›</span> <span className="text-(--text)">{bucket.name}</span>
            </span>
          ) : (
            <span>Backlog</span>
          )}
        </span>
      }
      title={item.title}
      status={item.run && <StatusPill status={`run:${item.run.status}`} />}
      actions={
        <>
          {item.run && STARTED_STATUSES.includes(item.run.status) && <StopButton key={item.run.id} onStop={() => props.onStop(item)} />}
          {retryable && (
            <Button onClick={() => props.onRetry(item)} variant="primary">
              Retry {bucket!.name}
            </Button>
          )}
          {/* One primary per panel: a Retry that shows is the main action, and the Move steps back to secondary. */}
          {next && (
            <ActionWithReason reason={blocked}>
              <Button onClick={() => props.onMove(item, next.id)} disabled={!!blocked} variant={retryable ? "secondary" : "primary"}>
                Move to {next.name} →{next.kind === "status" && <span className="font-normal"> sets {next.state}</span>}
              </Button>
            </ActionWithReason>
          )}
          {placement && (
            <ActionWithReason reason={cleanUpBlocked} hint="Delete this Work Item's folder, local branch and Runs, and take it out of the Pipeline">
              <Button onClick={() => setConfirmingCleanUp(true)} disabled={!!cleanUpBlocked || confirmingCleanUp || item.cleaningUp} variant="danger">
                {item.cleaningUp ? "Cleaning Up…" : "Clean Up"}
              </Button>
            </ActionWithReason>
          )}
          <Button asChild variant="secondary">
            <a href={item.url} target="_blank" rel="noreferrer">
              Open in {TRACKER_NAMES[item.tracker]} ↗
            </a>
          </Button>
        </>
      }
    >
      {!!item.run?.approvals.length && (
        <DetailSection title="Approval requests" count={item.run.approvals.length} status="run:awaiting_approval">
          <ApprovalRequests approvals={item.run.approvals} {...answers} />
        </DetailSection>
      )}
      {placement && confirmingCleanUp && <WorkItemCleanUp item={item} onCancel={() => setConfirmingCleanUp(false)} />}
      <DetailSection title="Details">
        <div className="flex flex-col gap-(--gap) text-(length:--type-dense) text-(--text-muted)">
          <p>
            {item.project}
            {item.sprint && <> · {item.sprint}</>}
          </p>
          {item.outOfScope && (
            <p className="text-(--text)">
              Out of scope in {TRACKER_MARKS[item.tracker]}: it's no longer open and assigned to you there. Clean it Up once you're done with it.
            </p>
          )}
          {/* In a Pipeline, the State changes only through Status Buckets (ADR 0001). */}
          {placement ? (
            <p>
              State in {TRACKER_NAMES[item.tracker]}: <span className={cn(CODE, "text-(--text)")}>{item.state}</span>
            </p>
          ) : (
            <StatePicker key={item.id} item={item} />
          )}
          {!bucket && <p>In the Backlog. Drag it into a Pipeline's first Bucket.</p>}
          {placement && !item.run && (
            <p>
              Branch: created from <span className={cn(CODE, "text-(--text)")}>{placement.pipeline.baseBranch}</span> when its first Run starts.
            </p>
          )}
        </div>
      </DetailSection>
      {item.run?.dirty && <UncommittedChanges key={`changes-${item.run.id}`} workItemId={item.id} />}
      <ChildList key={`children-${item.id}`} workItemId={item.id} />
      {placement && <RunHistory workItemId={item.id} latest={item.run ?? null} />}
    </DetailPanel>
  );
}

/** Stops the active Run. It stays active, and the board stays locked, until Claude has exited. */
function StopButton({ onStop }: { onStop: () => Promise<boolean> }) {
  const [pending, setPending] = useState(false);
  return (
    <Button
      onClick={() => {
        setPending(true);
        void onStop().then(accepted => accepted || setPending(false));
      }}
      pending={pending}
      variant="alarm"
    >
      {pending ? "Stopping…" : "■ Stop"}
    </Button>
  );
}

/**
 * Clean Up's inline confirmation, under the panel's header: what it deletes and any work it would lose. On success the
 * board.changed event takes the Work Item out of its Pipeline.
 */
function WorkItemCleanUp({ item, onCancel }: { item: WorkItem & Partial<BoardWorkItem>; onCancel: () => void }) {
  const cleanUp = useCleanUp(item.id, confirmed => api.cleanUp(item.id, confirmed));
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
      className="border-b border-(--border-subtle)"
    />
  );
}

/** What a stopped Run left uncommitted in the worktree, with the two ways to unlock the Work Item. */
function UncommittedChanges({ workItemId }: { workItemId: number }) {
  const [changes, setChanges] = useState<WorktreeChanges | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, confirmation] = useConfirm();
  useEffect(() => {
    api.changes(workItemId).then(setChanges, e => setError((e as Error).message));
  }, [workItemId]);

  // On success the board reloads and this section goes away.
  async function resolve(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <DetailSection title="Uncommitted changes" count={changes?.files.length}>
      <div className="flex flex-col gap-(--gap) text-(length:--type-dense) text-(--text-muted)">
        <p>The stopped Run left these in the worktree. Moves and Prompt changes stay blocked until you discard them or commit them as WIP.</p>
        {changes && (
          <>
            <ul className={cn(CODE, "text-(--text)")}>
              {changes.files.map(f => (
                <li key={f.path}>
                  <span className="inline-block w-(--file-status-width) text-(--text-muted)">{f.status}</span>
                  {f.path}
                </li>
              ))}
            </ul>
            <details open>
              <summary className="cursor-pointer text-(length:--type-label) font-semibold hover:text-(--text)">Diff</summary>
              <pre className={cn(CODE, "mt-(--gap-tight) max-h-80 overflow-auto rounded-(--corner-tag) bg-(--surface-sunken) py-(--gap-tight) leading-5")}>
                {changes.diff.split("\n").map((line, i) => (
                  <div key={i} className={cn("px-(--gap)", diffStyle(line))}>
                    {line || " "}
                  </div>
                ))}
              </pre>
            </details>
          </>
        )}
        <div className="flex gap-(--gap)">
          <Button
            disabled={busy}
            onClick={async () =>
              (await ask({
                question: "Discard every uncommitted change in the worktree?",
                detail: "This can't be undone.",
                action: "Discard changes",
                variant: "alarm",
              })) && resolve(() => api.discardChanges(workItemId))
            }
            variant="alarm"
          >
            Discard
          </Button>
          <Button pending={busy} onClick={() => resolve(() => api.commitWip(workItemId))} variant="primary">
            Commit as WIP
          </Button>
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
      {confirmation}
    </DetailSection>
  );
}

/** The colours of one line of a unified diff. */
function diffStyle(line: string) {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")) return "text-(--text-muted)";
  if (line.startsWith("+")) return "bg-(--diff-added-surface) text-(--diff-added)";
  if (line.startsWith("-")) return "bg-(--diff-removed-surface) text-(--diff-removed)";
  if (line.startsWith("@@")) return "text-(--diff-hunk)";
  return "text-(--text)";
}

/**
 * Clean Up's confirmation, behind its look (ds/CleanUpConfirmation.tsx): reads what Clean Up would lose, then Cleans Up
 * confirming those losses. If that fails, it says why and reads the losses again, since they may have changed.
 */
export function useCleanUp(workItemId: number, cleanUp: (confirmed: Awaited<ReturnType<typeof api.cleanUpLosses>>) => Promise<unknown>) {
  const [losses, setLosses] = useState<Awaited<ReturnType<typeof api.cleanUpLosses>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const readLosses = () => api.cleanUpLosses(workItemId).then(setLosses, e => setError((e as Error).message));
  useEffect(() => void readLosses(), [workItemId]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await cleanUp(losses!);
    } catch (e) {
      setError((e as Error).message);
      setLosses(null);
      await readLosses();
      setBusy(false);
    }
  }
  return { losses, error, busy, confirm };
}
