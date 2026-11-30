// A Work Item's Run History and a Run's live Transcript, on the design system's roles (ADR 0015 lists the Transcript as
// one of its domain pieces). The Work Item panel shows the Transcript; the Question dialog its tail.
import { Tabs as TabsPrimitive } from "radix-ui";
import { useEffect, useState } from "react";
import { isActive } from "../../../server/board.ts";
import { outcomeOf, type Activity, type DiffLine, type ToolCall, type TranscriptEntry } from "../../../server/transcript.ts";
import { api, onServerEvent, type AskedQuestion, type Nudge, type RunBrief, type WorkItemRuns, type WorkItemTotals } from "../../api.ts";
import { useNow } from "../Ago.tsx";
import { Hint } from "../Hint.tsx";
import { Markdown } from "../Markdown.tsx";
import {
  API_EQUIVALENT,
  AWAITING,
  compactTokens,
  duration,
  elapsed,
  RESULT_LINES,
  TIMINGS,
  tokenBreakdown,
  totalDuration,
  useOpenRows,
  useTranscript,
} from "../RunParts.tsx";
import { cn } from "@/lib/utils";
import { Button } from "./Button.tsx";
import { DetailSection } from "./DetailPanel.tsx";
import { CODE } from "./classes.ts";
import { focusRing } from "./focus.ts";
import { SectionHeader } from "./SectionHeader.tsx";
import { StatusPill } from "./Status.tsx";

const meta = "font-(family-name:--typeface-code) text-(length:--type-mono) text-(--text-muted)";

/**
 * A Work Item's Runs, the Detail panel's last section: their totals, then one tab per Run (Bucket · status), the latest
 * chosen until the user picks another, and the chosen Run's live Transcript. A new Run takes the Transcript over.
 */
export function RunHistory({ workItemId, latest }: { workItemId: number; latest: RunBrief | null }) {
  const [history, setHistory] = useState<(WorkItemRuns & { loadedAt: number }) | null>(null);
  const [chosen, choose] = useState<number | null>(null);
  useEffect(() => {
    let stale = false;
    const load = () => api.runs(workItemId).then(r => !stale && setHistory({ ...r, loadedAt: Date.now() }), () => {});
    void load();
    const offChanged = onServerEvent("run.changed", e => e.workItemId === workItemId && void load());
    // An active Run's live tokens and time count toward the totals.
    const offEvent = onServerEvent("run.event", e => e.workItemId === workItemId && e.tokens && void load());
    return () => {
      stale = true;
      offChanged();
      offEvent();
    };
  }, [workItemId]);
  useEffect(() => {
    choose(null);
  }, [latest?.id]);

  if (!history) return null;
  const { runs, totals } = history;
  if (!runs.length)
    return (
      <DetailSection title="Run History">
        <p className="text-(length:--type-dense) text-(--text-muted)">No Runs yet. The first one starts when it enters a Prompt Bucket.</p>
      </DetailSection>
    );
  const value = String(chosen ?? runs.at(-1)!.id);
  return (
    <section aria-label="Run History" className="border-b border-(--border-subtle) last:border-b-0">
      <TabsPrimitive.Root value={value} onValueChange={v => choose(Number(v))} className="flex flex-col">
        <SectionHeader level={3} title="Run History" count={runs.length} className="px-(--pad-panel)" />
        <div className="border-b border-(--border-subtle) px-(--pad-panel) pt-(--gap)">
          {totals && <TotalsLine totals={totals} since={runs.some(r => isActive(r.status) && r.status !== "queued") ? history.loadedAt : null} />}
          <TabsPrimitive.List className="-mb-px flex gap-(--gap-tight) overflow-x-auto pt-(--gap)">
            {runs.map(r => (
              <TabsPrimitive.Trigger
                key={r.id}
                value={String(r.id)}
                className={cn(
                  "flex h-(--row-height) shrink-0 items-center gap-(--gap) rounded-t-(--corner-control) border border-transparent px-(--pad-row) text-(length:--type-dense) text-(--text-muted)",
                  "hover:text-(--text) data-[state=active]:border-(--border-subtle) data-[state=active]:border-b-(--surface-scope) data-[state=active]:bg-(--surface-scope) data-[state=active]:text-(--text)",
                  focusRing,
                )}
              >
                {r.bucketName} · <StatusPill status={`run:${r.status}`} className="border-0 px-0" />
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>
        </div>
        <TabsPrimitive.Content value={value} className="flex flex-col">
          <Transcript key={value} id={Number(value)} />
        </TabsPrimitive.Content>
      </TabsPrimitive.Root>
    </section>
  );
}

/**
 * What the Work Item's Runs have taken: when the first started, how long they ran in all, their tokens and cost. While a
 * Run is active, `since` is when the totals were loaded, and the time keeps counting from there.
 */
function TotalsLine({ totals, since }: { totals: WorkItemTotals; since: number | null }) {
  const now = useNow(since !== null);
  const durationMs = totals.durationMs + (since === null ? 0 : Math.max(0, now - since));
  const started = new Date(totals.firstStartedAt).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <div className={cn(meta, "flex flex-wrap gap-x-(--gap-tight)")}>
      <span>First Run started {started}</span>
      <Hint text="The sum of the Runs' durations, not counting time between them">
        <span>
          · {totalDuration(durationMs)} across {totals.runCount} {totals.runCount === 1 ? "Run" : "Runs"}
        </span>
      </Hint>
      <Hint text={tokenBreakdown(totals.tokens)}>
        <span>· {compactTokens(totals.tokens.total)} tokens</span>
      </Hint>
      {totals.costUsd !== null && (
        <Hint text={API_EQUIVALENT}>
          <span>· API-equivalent ${totals.costUsd.toFixed(2)}</span>
        </Hint>
      )}
    </div>
  );
}

/**
 * One Run: when it ran, its model, tokens and cost, its Prompt and Questions, and its live Transcript, which follows new
 * entries only while it's scrolled to the bottom, so reading back is never interrupted. A running Work Item Run can be
 * Nudged from under it.
 */
export function Transcript({ id }: { id: number }) {
  const { run, error, transcript, scroller, onScroll } = useTranscript(id);

  if (error) return <p className="p-(--pad-panel) text-(length:--type-dense) text-(--error-text)">{error}</p>;
  if (!run || !transcript) return null;
  return (
    <div className="flex flex-col bg-(--surface-scope)">
      <div className={cn(meta, "flex flex-wrap gap-x-(--pad-row) gap-y-(--gap-tight) border-b border-(--border-subtle) px-(--pad-panel) py-(--gap)")}>
        <span>
          {run.status === "queued" ? "Waiting for a free slot since" : "Started"} {new Date(run.startedAt).toLocaleString()}
        </span>
        {transcript.model && <span>· {transcript.model}</span>}
        {run.endedAt && <span>· took {duration(run.startedAt, run.endedAt)}</span>}
        {run.tokens && (
          <Hint text={tokenBreakdown(run.tokens)}>
            <span>· {compactTokens(run.tokens.total)} tokens</span>
          </Hint>
        )}
        {run.costUsd !== null && (
          <Hint text={API_EQUIVALENT}>
            <span>· API-equivalent ${run.costUsd.toFixed(2)}</span>
          </Hint>
        )}
        {run.resumesRunId !== null && <span>· Resumes Run {run.resumesRunId}, continuing its conversation</span>}
        {run.commentPostedAt && <span>· result posted as a comment</span>}
        {run.commentError && <span className="w-full text-(--error-text)">{run.commentError}</span>}
        <span className="ml-auto">
          {run.pipelineName} › {run.bucketName}
        </span>
      </div>
      <Disclosure summary="Prompt">
        <p className={cn(CODE, "whitespace-pre-wrap text-(--text)")}>{run.prompt}</p>
      </Disclosure>
      <QuestionHistory questions={run.questions} />
      <div
        ref={scroller}
        onScroll={onScroll}
        aria-label="Transcript"
        role="log"
        className="max-h-[60vh] min-h-(--transcript-min-height) overflow-auto px-(--pad-panel) py-(--pad-row)"
      >
        <TranscriptEntries entries={transcript.entries} workItemId={run.workItemId} />
        <ActivityRow activity={transcript.activity} />
      </div>
      {run.status === "running" && run.workItemId !== undefined && <NudgeBox workItemId={run.workItemId} />}
    </div>
  );
}

/** The last `count` entries of a Run's Transcript and what it's doing now, kept current while it runs, with rows still openable. */
export function RecentOutput({ runId, count = 5 }: { runId: number; count?: number }) {
  const { run, error, transcript, scroller, onScroll } = useTranscript(runId);
  if (error) return <p className="p-(--pad-row) text-(length:--type-dense) text-(--error-text)">{error}</p>;
  if (!run || !transcript) return <p className="p-(--pad-row) text-(length:--type-dense) text-(--text-muted)">Loading…</p>;
  return (
    <div ref={scroller} onScroll={onScroll} className="max-h-64 overflow-auto rounded-b-(--corner-control) bg-(--surface-scope) p-(--pad-row)">
      {transcript.entries.length || transcript.activity ? (
        <>
          <TranscriptEntries entries={transcript.entries.slice(-count)} />
          <ActivityRow activity={transcript.activity} />
        </>
      ) : (
        <span className="text-(length:--type-dense) text-(--text-faint)">Nothing yet.</span>
      )}
    </div>
  );
}

/** A collapsible line under the Run's details: the Prompt, or the Questions it asked. */
function Disclosure({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="border-b border-(--border-subtle) px-(--pad-panel) py-(--gap) text-(length:--type-dense) text-(--text-muted)">
      <summary className={cn("cursor-pointer rounded-(--corner-tag) text-(length:--type-label) font-semibold hover:text-(--text)", focusRing)}>{summary}</summary>
      <div className="mt-(--gap)">{children}</div>
    </details>
  );
}

/** Tells the running Run something, heard Next (the default: once the tool calls under way finish) or Now. */
function NudgeBox({ workItemId }: { workItemId: number }) {
  const [text, setText] = useState("");
  const [timing, setTiming] = useState<Nudge["timing"]>("next");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = () => {
    if (!text.trim() || sending) return;
    setSending(true);
    setError(null);
    api
      .nudge(workItemId, text, timing)
      .then(
        () => setText(""),
        e => setError((e as Error).message),
      )
      .finally(() => setSending(false));
  };
  return (
    <form
      className="flex flex-col gap-(--gap) border-t border-(--border-subtle) bg-(--surface-raised) px-(--pad-panel) py-(--pad-row)"
      onSubmit={e => {
        e.preventDefault();
        send();
      }}
    >
      <div className="flex items-end gap-(--gap)">
        <textarea
          rows={2}
          value={text}
          disabled={sending}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="Nudge Claude, such as “use the v2 endpoint”"
          aria-label="Nudge"
          className={cn(
            "min-w-0 flex-1 resize-none rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-sunken) px-(--gap) py-(--gap-tight) text-(length:--type-body) text-(--text) placeholder:text-(--text-faint) disabled:opacity-(--action-disabled-opacity)",
            focusRing,
          )}
        />
        <Hint text={TIMINGS[timing].hint}>
          <Button type="submit" disabled={!text.trim()} pending={sending} variant={timing === "now" ? "alarm" : "secondary"}>
            {sending ? "Sending…" : `Send ${TIMINGS[timing].label}`}
          </Button>
        </Hint>
      </div>
      <div className="flex gap-(--gap-tight)" role="radiogroup" aria-label="When Claude hears it">
        {(Object.keys(TIMINGS) as Nudge["timing"][]).map(t => (
          <Hint key={t} text={TIMINGS[t].hint}>
            <button
              type="button"
              role="radio"
              aria-checked={timing === t}
              onClick={() => setTiming(t)}
              className={cn(
                "h-(--control-height-small) rounded-(--corner-control) border px-(--gap) text-(length:--type-label)",
                timing === t ? "border-(--selection-outline) bg-(--selection-fill) text-(--text)" : "border-transparent text-(--text-muted) hover:text-(--text)",
                focusRing,
              )}
            >
              {TIMINGS[t].label}
            </button>
          </Hint>
        ))}
      </div>
      {error && <p className="text-(length:--type-dense) text-(--error-text)">{error}</p>}
    </form>
  );
}

/** What an active Run is doing now: a spinner, its label and how long the Run has been going. */
function ActivityRow({ activity }: { activity: Activity }) {
  const now = useNow(activity !== null);
  if (!activity) return null;
  return (
    <div className="mt-(--pad-row) flex items-center gap-(--gap) text-(length:--type-dense) text-(--status-run-running)">
      <span aria-hidden className="size-(--spinner-size) shrink-0 animate-spin rounded-(--corner-lamp) border-2 border-current border-t-transparent" />
      <span className="truncate">{activity.label}</span>
      <span className={cn(CODE, "shrink-0 text-(--text-faint)")}>{elapsed(Math.max(0, now - Date.parse(activity.since)))}</span>
    </div>
  );
}

/** A Nudge's state as its word. Only a Nudge that wasn't heard is marked, as an error; the rest are plain words. */
const NUDGE_MARK: Record<Nudge["state"], { label: string; style: string }> = {
  waiting: { label: "waiting", style: "text-(--text)" },
  heard: { label: "heard", style: "text-(--text-faint)" },
  withdrawn: { label: "withdrawn", style: "text-(--text-faint)" },
  not_heard: { label: "not heard", style: "text-(--error-text)" },
};

/** A Nudge as the user's own message, marked with its state; while waiting, it can be withdrawn given its Work Item. */
function NudgeBubble({ entry, workItemId }: { entry: Extract<TranscriptEntry, { kind: "nudge" }>; workItemId?: number }) {
  const [withdrawing, setWithdrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const withdraw = (onWorkItem: number) => {
    setWithdrawing(true);
    setError(null);
    // The Nudge's change arrives as a server event, which marks it withdrawn.
    api.withdrawNudge(onWorkItem, entry.id).catch(e => setError((e as Error).message)).finally(() => setWithdrawing(false));
  };
  return (
    <div className="ml-auto w-fit max-w-[85%] rounded-(--corner-control) border border-(--border-subtle) bg-(--surface-raised) px-(--pad-row) py-(--gap)">
      <p className="whitespace-pre-wrap">{entry.text}</p>
      <div className={cn(CODE, "mt-(--gap-tight) flex items-center justify-end gap-(--gap)")}>
        {entry.state === "waiting" && workItemId !== undefined && (
          <Button variant="ghost" size="small" pending={withdrawing} onClick={() => withdraw(workItemId)}>
            {withdrawing ? "Withdrawing…" : "Withdraw"}
          </Button>
        )}
        {entry.timing === "now" && <span className="font-semibold text-(--text)">now</span>}
        <span className={NUDGE_MARK[entry.state].style}>{NUDGE_MARK[entry.state].label}</span>
      </div>
      {error && <p className="mt-(--gap-tight) text-right text-(length:--type-dense) text-(--error-text)">{error}</p>}
    </div>
  );
}

/** An Approval in the Transcript, by what came of it: amber only while it waits on the user. */
const DECISION_STYLE: Record<"approved" | "denied" | "abandoned" | "pending", string> = {
  approved: "border-(--border-strong) text-(--text)",
  denied: "border-(--error-text) text-(--error-text)",
  abandoned: "border-(--status-run-interrupted) text-(--status-run-interrupted)",
  pending: "border-(--status-run-awaiting-approval) text-(--status-run-awaiting-approval)",
};

/**
 * Transcript entries: Claude's messages as prose, tool rows that open to show each call, Questions, Approvals, Nudges
 * and the end. Given the Run's Work Item, a waiting Nudge can be withdrawn.
 */
export function TranscriptEntries({ entries, workItemId }: { entries: TranscriptEntry[]; workItemId?: number }) {
  const { open, toggle } = useOpenRows();
  return (
    <div className="flex flex-col gap-(--pad-row) text-(length:--type-dense) leading-relaxed text-(--text)">
      {entries.map(e => {
        switch (e.kind) {
          case "message":
            return <Markdown key={e.key} source={e.text} />;
          case "tools":
            return <ToolRow key={e.key} entry={e} open={open.has(e.key)} onToggle={() => toggle(e.key)} />;
          case "question":
            return (
              <div key={e.key} className="flex flex-col gap-(--gap-tight) rounded-(--corner-control) border-l-2 border-(--status-run-awaiting-answer) bg-(--surface-raised) px-(--pad-row) py-(--gap)">
                {e.questions.map(q => (
                  <div key={q.label}>
                    <QuestionLabel>{q.label}</QuestionLabel>
                    <span className={q.outcome === null ? "text-(--status-run-awaiting-answer)" : "text-(--text)"}>{q.outcome ?? AWAITING}</span>
                  </div>
                ))}
              </div>
            );
          case "nudge":
            return <NudgeBubble key={e.key} entry={e} workItemId={workItemId} />;
          case "approval":
            return (
              <p key={e.key} className={cn(CODE, "rounded-(--corner-control) border-l-2 bg-(--surface-raised) px-(--pad-row) py-(--gap)", DECISION_STYLE[e.decision ?? "pending"])}>
                {e.text}
              </p>
            );
          case "end":
            return e.outcome === "finished" ? (
              <p key={e.key} className={cn(CODE, "text-(--text-faint)")}>
                {["Finished", e.durationMs !== null && elapsed(e.durationMs), e.tokens !== null && `${compactTokens(e.tokens)} tokens`].filter(Boolean).join(" · ")}
              </p>
            ) : (
              <p key={e.key} className="rounded-(--corner-control) border-l-2 border-(--error-text) bg-(--error-surface) px-(--pad-row) py-(--gap) whitespace-pre-wrap text-(--error-text)">
                {e.reason}
              </p>
            );
        }
      })}
    </div>
  );
}

/** A muted summary of consecutive tool calls that opens to show each one; in the error colour when one of them failed. */
function ToolRow({ entry, open, onToggle }: { entry: Extract<TranscriptEntry, { kind: "tools" }>; open: boolean; onToggle: () => void }) {
  return (
    <div>
      <button
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          "flex max-w-full items-center gap-(--gap-tight) rounded-(--corner-tag) text-left",
          entry.failed ? "text-(--error-text)" : "text-(--text-muted) hover:text-(--text)",
          focusRing,
        )}
      >
        <span className="truncate">{entry.summary}</span>
        {entry.interrupted && <span className={cn(CODE, "shrink-0 text-(--status-run-interrupted)")}>interrupted</span>}
        {entry.changes && (
          <span className={cn(CODE, "shrink-0")}>
            <span className="text-(--diff-added)">+{entry.changes.added}</span> <span className="text-(--diff-removed)">−{entry.changes.removed}</span>
          </span>
        )}
        <span aria-hidden className={cn("shrink-0 text-(--text-faint) transition-transform", open && "rotate-90")}>
          ›
        </span>
      </button>
      {open && (
        <div className="mt-(--gap) flex flex-col gap-(--pad-row) border-l border-(--border-subtle) pl-(--pad-row)">
          {entry.calls.map(call =>
            call.diff && !call.isError ? <EditDetail key={call.id} call={call} diff={call.diff} /> : <OutputDetail key={call.id} call={call} />,
          )}
        </div>
      )}
    </div>
  );
}

/** One tool call's name and input, and its result cut to a few lines until the user asks for more. */
function OutputDetail({ call }: { call: ToolCall }) {
  const [more, setMore] = useState(false);
  const lines = call.result?.split("\n") ?? [];
  const cut = !more && lines.length > RESULT_LINES;
  return (
    <div className={cn(CODE, "leading-5")}>
      <div className={cn("font-semibold", call.isError ? "text-(--error-text)" : "text-(--text)")}>{call.name}</div>
      {call.input && <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-(--text-muted)">{call.input}</pre>}
      {call.interrupted && <p className="mt-(--gap-tight) text-(--status-run-interrupted)">Interrupted by a Now Nudge</p>}
      {call.result !== null && (
        <pre
          className={cn(
            "mt-(--gap-tight) overflow-auto rounded-(--corner-tag) bg-(--surface-sunken) px-(--gap) py-(--gap-tight) whitespace-pre-wrap",
            call.isError ? "text-(--error-text)" : "text-(--text-muted)",
          )}
        >
          {cut ? lines.slice(0, RESULT_LINES).join("\n") : call.result || "(no output)"}
        </pre>
      )}
      {lines.length > RESULT_LINES && (
        <button onClick={() => setMore(!more)} className={cn("mt-(--gap-tight) rounded-(--corner-tag) text-(--text-faint) hover:text-(--text)", focusRing)}>
          {more ? "show less" : `show more (${lines.length - RESULT_LINES} more lines)`}
        </button>
      )}
    </div>
  );
}

/** How a diff line of each kind is marked and coloured. */
export const DIFF_LINE: Record<DiffLine["kind"], { mark: string; style: string }> = {
  same: { mark: " ", style: "text-(--text-muted)" },
  added: { mark: "+", style: "bg-(--diff-added-surface) text-(--diff-added)" },
  removed: { mark: "-", style: "bg-(--diff-removed-surface) text-(--diff-removed)" },
};

/** An edit or write: its file, and each of its hunks as added and removed lines. */
function EditDetail({ call, diff }: { call: ToolCall; diff: DiffLine[][] }) {
  return (
    <div className={cn(CODE, "leading-5")}>
      <div className="font-semibold text-(--text)">{call.name}</div>
      {call.input && <div className="truncate text-(--text-muted)">{call.input}</div>}
      {diff.map((hunk, i) => (
        <pre key={i} className="mt-(--gap-tight) max-h-80 overflow-auto rounded-(--corner-tag) bg-(--surface-sunken) py-(--gap-tight)">
          {hunk.map((line, j) => (
            <div key={j} className={cn("px-(--gap) whitespace-pre-wrap", DIFF_LINE[line.kind].style)}>
              {DIFF_LINE[line.kind].mark} {line.text}
            </div>
          ))}
        </pre>
      ))}
    </div>
  );
}

/** A question's header, as a small label. */
const QuestionLabel = ({ children }: { children: string }) => (
  <span className={cn(CODE, "mr-(--gap) rounded-(--corner-tag) border border-(--border-subtle) px-(--gap-tight) text-(length:--type-label) font-semibold text-(--text-muted) uppercase")}>
    {children}
  </span>
);

const OUTCOME_STYLE: Record<AskedQuestion["outcome"], string> = {
  pending: "text-(--status-run-awaiting-answer)",
  answered: "text-(--text)",
  skipped: "text-(--text-muted)",
  abandoned: "text-(--status-run-interrupted)",
};

/** The Questions the Run asked, read-only, each question with what came of it. */
function QuestionHistory({ questions }: { questions: AskedQuestion[] }) {
  if (!questions.length) return null;
  return (
    <Disclosure summary={questions.length === 1 ? "1 Question" : `${questions.length} Questions`}>
      <ol className="flex flex-col gap-(--gap)">
        {questions.map(q => (
          <li key={q.id} className="flex flex-col gap-(--gap-tight)">
            <span className={cn(CODE, "text-(--text-faint)")}>Asked {new Date(q.requestedAt).toLocaleString()}</span>
            {q.questions.map(({ question, header }) => {
              const outcome = outcomeOf(q, question);
              return (
                <div key={question}>
                  {header && <QuestionLabel>{header}</QuestionLabel>}
                  <span className="text-(--text-muted)">{question}</span>
                  <span className={cn("block pl-(--pad-row)", OUTCOME_STYLE[q.outcome])}>→ {outcome ?? AWAITING}</span>
                </div>
              );
            })}
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}
