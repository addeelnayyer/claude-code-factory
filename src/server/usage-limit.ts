// The Usage Limit: how much of the Claude plan's allowance is used, as Claude last reported it during a Run. It only
// displays; nothing reads it to decide how Runs behave, and nothing asks Claude for it.
import type { Database } from "bun:sqlite";
import type { ClaudeEvent } from "./claude/runner.ts";
import type { AppEvent, EventBus } from "./events.ts";
import { readSetting, writeSetting } from "./settings.ts";

/** One window of the allowance: the share used (0–1) and when it resets (epoch seconds). */
export type UsageWindow = { utilization: number; resetsAt: number };

export type UsageLimit = {
  /** Claude's word for where the plan stands; anything but "allowed" means it is limited. */
  status: string;
  isUsingOverage: boolean;
  /** Null when Claude didn't report that window, which isn't the same as none of it used. */
  sevenDay: UsageWindow | null;
  fiveHour: UsageWindow | null;
  /** When the reading was received. */
  asOf: string;
};

const SETTING_KEY = "usage-limit";

/** Whether Claude reports the plan as limited. */
export const isLimited = (reading: UsageLimit) => reading.status !== "allowed";

/** The latest reading, or null before any Run has reported one. */
export const readUsageLimit = (db: Database) => readSetting<UsageLimit>(db, SETTING_KEY);

/** The reading a `rate_limit_event` carries, stamped `asOf`; null for any other event, or one without a status. */
function usageLimitOf(event: ClaudeEvent, asOf: string): UsageLimit | null {
  if (event.type !== "rate_limit_event") return null;
  const info = (event.rate_limit_info ?? {}) as Record<string, unknown>;
  if (typeof info.status !== "string") return null;
  const windows = (info.unifiedWindows ?? {}) as Record<string, unknown>;
  return {
    status: info.status,
    isUsingOverage: info.isUsingOverage === true,
    sevenDay: windowOf(windows.seven_day),
    fiveHour: windowOf(windows.five_hour),
    asOf,
  };
}

function windowOf(value: unknown): UsageWindow | null {
  const { utilization, resetsAt } = (value ?? {}) as Record<string, unknown>;
  return typeof utilization === "number" && typeof resetsAt === "number" ? { utilization, resetsAt } : null;
}

/** Watches Runs' events: each reading Claude reports replaces the stored one and is announced. */
export function createUsageLimit({ db, events }: { db: Database; events: EventBus }) {
  return {
    onEvent(event: AppEvent) {
      if (event.type !== "run.event" || event.data.event.type !== "rate_limit_event") return;
      const reading = usageLimitOf(event.data.event, new Date().toISOString());
      if (!reading) return;
      writeSetting(db, SETTING_KEY, reading);
      events.publish({ type: "usage-limit.changed", data: reading });
    },
  };
}
