// Run hooks and formatting shared by the Run views: a strip's last line, a Run's live Transcript, Approval answers, and
// times and tokens as the screens write them. The views themselves are ds/Transcript.tsx and ds/ApprovalRequests.tsx.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isActive } from "../../server/board.ts";
import { transcript } from "../../server/transcript.ts";
import { api, onServerEvent, type Answer, type RunBrief, type RunTokens, type RunWithLog } from "../api.ts";

/** The Run's last log line, following its live events. */
export function useLastLine(run: RunBrief | null): string | null {
  const [live, setLive] = useState<{ runId: number; line: string } | null>(null);
  const runId = run?.id;
  const running = isActive(run?.status);
  useEffect(() => {
    if (!running) return;
    return onServerEvent("run.event", e => {
      if (e.runId === runId && e.line) setLive({ runId, line: e.line });
    });
  }, [runId, running]);
  return running && live && live.runId === runId ? live.line : (run?.lastLine ?? null);
}

/** One Run with its log, kept current while it's running. */
function useRun(id: number): { run: RunWithLog | null; error: string | null } {
  const [run, setRun] = useState<RunWithLog | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    const load = () => api.run(id).then(r => !stale && setRun(r), e => !stale && setError((e as Error).message));
    setRun(null);
    void load();
    const offEvent = onServerEvent("run.event", e => {
      if (e.runId !== id) return;
      // Events that arrived before the load answered are already in it.
      setRun(r => (r && r.events.length === e.seq ? { ...r, events: [...r.events, e.event], tokens: e.tokens ?? r.tokens } : r));
    });
    const offChanged = onServerEvent("run.changed", e => e.runId === id && void load());
    // A Nudge sent or heard since the load answered takes its place, or joins the end.
    const offNudge = onServerEvent("nudge.changed", ({ runId, nudge }) => {
      if (runId !== id) return;
      setRun(r => {
        if (!r) return r;
        const i = r.nudges.findIndex(n => n.id === nudge.id);
        return { ...r, nudges: i < 0 ? [...r.nudges, nudge] : r.nudges.map((n, j) => (j === i ? nudge : n)) };
      });
    });
    return () => {
      stale = true;
      offEvent();
      offChanged();
      offNudge();
    };
  }, [id]);
  return { run, error };
}

/**
 * One Run and its Transcript, kept current, with the scroller it's shown in. The scroller follows new entries only while
 * it's scrolled to the bottom.
 */
export function useTranscript(id: number) {
  const { run, error } = useRun(id);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const built = useMemo(() => (run ? transcript(run) : null), [run]);
  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [built]);
  return { run, error, transcript: built, scroller, onScroll };
}

/** The keys of the Transcript rows the user opened, which stay open as entries arrive, and a toggle for one. */
export function useOpenRows() {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback(
    (key: string) =>
      setOpen(was => {
        const now = new Set(was);
        if (!now.delete(key)) now.add(key);
        return now;
      }),
    [],
  );
  return { open, toggle };
}

/** When a Nudge is heard, as the Nudge box offers it. */
export const TIMINGS = {
  next: { label: "Next", hint: "Heard once the tool calls under way finish" },
  now: { label: "Now", hint: "Cancels the tool calls under way, so Claude hears it at once" },
} as const;

/** How many lines of a tool call's result a Transcript shows until the user asks for more. */
export const RESULT_LINES = 20;

/** What a Transcript writes for a question still waiting on its answer. */
export const AWAITING = "awaiting an answer";

/**
 * Answers a Run's Approval requests, one at a time: which is being answered (`busy`), and why the last answer failed. The
 * request leaves when the board reloads, not here, so a Run's row stays until its last request is answered.
 */
export function useApprovalAnswers() {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function onAnswer(id: number, decision: Answer) {
    setBusy(id);
    setError(null);
    try {
      await api.answerApproval(id, decision); // the board reloads without it
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return { busy, error, onAnswer };
}

export const duration = (from: string, to: string) => elapsed(Date.parse(to) - Date.parse(from));

/** A time in seconds, or minutes and seconds, such as 45s or 12m 30s. */
export function elapsed(ms: number) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** A total time in minutes, or seconds while it's under one, such as 45s, 50 min or 2h 5m. */
export function totalDuration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export const API_EQUIVALENT = "What these tokens would cost on the Claude API; not a bill on your plan";

const COMPACT = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** A token count in a few characters, such as 950, 12.4K or 1.2M. */
export const compactTokens = (n: number) => COMPACT.format(n);

export function tokenBreakdown(t: RunTokens) {
  const n = (v: number) => v.toLocaleString();
  return `Input ${n(t.input)}\nOutput ${n(t.output)}\nCache read ${n(t.cacheRead)}\nCache write ${n(t.cacheWrite)}`;
}
