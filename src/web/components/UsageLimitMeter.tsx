import { useEffect, useState } from "react";
import { isLimited } from "../../server/usage-limit.ts";
import { api, onServerEvent, type UsageLimit, type UsageWindow } from "../api.ts";
import { Hint } from "./Hint.tsx";

const LABEL = "text-(length:--type-label) font-semibold text-(--text-faint)";

/**
 * The Usage Limit as Runs last reported it, kept current by the server's events; never fetched from Claude. In the rail
 * only the gauges show; their words are still read out.
 */
export function UsageLimitMeter() {
  const [reading, setReading] = useState<UsageLimit | null | undefined>(undefined);
  useEffect(() => {
    const off = onServerEvent("usage-limit.changed", setReading);
    api.usageLimit().then(
      // An event may have arrived first; it's the fresher reading.
      initial => setReading(current => (current === undefined ? initial : current)),
      e => console.error("Usage Limit:", e),
    );
    return off;
  }, []);
  if (reading === undefined) return null;
  if (reading === null)
    return (
      <Hint text="Usage Limit: no Run has reported one yet">
        <div className="border-b border-(--border-subtle) px-(--pad-panel) py-(--pad-row) rail:px-(--gap)">
          <span className={`${LABEL} rail:sr-only`}>Usage: no reading yet</span>
          <span aria-hidden className={`${LABEL} hidden text-center rail:block`}>
            —
          </span>
        </div>
      </Hint>
    );

  const windows = [["Week", reading.sevenDay], ["5h", reading.fiveHour]] as const;
  const limited = isLimited(reading);
  const tooltip = [
    ...windows.map(([label, w]) => `${label}: ${w ? `resets ${new Date(w.resetsAt * 1000).toLocaleString()}` : "not reported"}`),
    ...(limited ? [`Claude reports the plan as limited (${reading.status})`] : []),
    ...(reading.isUsingOverage ? ["Using overage"] : []),
    `As of ${new Date(reading.asOf).toLocaleString()}`,
  ].join("\n");
  return (
    <Hint text={tooltip}>
      <div className="space-y-(--gap) border-b border-(--border-subtle) px-(--pad-panel) py-(--pad-row) rail:px-(--gap)">
        <div className="flex items-center justify-between rail:sr-only">
          <span className={LABEL}>Usage</span>
          {limited && <span className="text-(length:--type-label) font-bold text-(--usage-limited)">Limited</span>}
        </div>
        {windows.map(([label, w]) => (
          <Gauge key={label} label={label} window={w} limited={limited} />
        ))}
      </div>
    </Hint>
  );
}

/** One window as a gauge with a mark at 80%, where it turns to caution. */
function Gauge({ label, window: w, limited }: { label: string; window: UsageWindow | null; limited: boolean }) {
  const used = w?.utilization ?? 0;
  const tone = limited || used >= 1 ? "--usage-limited" : used >= 0.8 ? "--usage-near" : "--usage-under";
  return (
    <div
      role="group"
      aria-label={label}
      className="grid grid-cols-[2.25rem_1fr_2.5rem] items-center gap-(--gap) font-(family-name:--typeface-code) text-(length:--type-mono) rail:grid-cols-1"
    >
      <span className="text-(--text-muted) rail:sr-only">{label}</span>
      <span className="relative h-(--bar-height) overflow-hidden rounded-(--corner-control) bg-(--usage-track)">
        <span className="absolute inset-y-0 left-0" style={{ width: `${Math.min(used, 1) * 100}%`, background: `var(${tone})` }} />
        <span className="absolute inset-y-0 left-[80%] w-px bg-(--usage-mark)" />
      </span>
      <span className="text-right text-(--text) rail:sr-only">{percent(w)}</span>
    </div>
  );
}

const percent = (w: UsageWindow | null) => (w ? `${Math.round(w.utilization * 100)}%` : "—");
