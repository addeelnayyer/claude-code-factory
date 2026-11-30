import { useEffect, useState } from "react";
import { Hint } from "./Hint.tsx";

/** The time now, kept current every `everyMs` (a second by default) while `live`. */
export function useNow(live: boolean, everyMs = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [live, everyMs]);
  return now;
}

/** How long before `now` the moment `at` was, such as "just now", "4 min ago", "2h 5m ago" or "3d ago". */
export function agoText(at: string, now: number): string {
  const seconds = Math.max(0, (now - Date.parse(at)) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}

/** How long ago `at` was, after `verb` if given (such as "asked 4 min ago"), kept up to date, with the exact local time in a tooltip. */
export function Ago({ at, verb, className }: { at: string; verb?: string; className?: string }) {
  const text = agoText(at, useNow(true, 15_000));
  return (
    <Hint text={new Date(at).toLocaleString()}>
      <time dateTime={at} className={className}>
        {verb ? `${verb} ${text}` : text}
      </time>
    </Hint>
  );
}
