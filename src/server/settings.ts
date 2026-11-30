import type { Database } from "bun:sqlite";
import type { UnblockingStates } from "./tracker.ts";

export type Settings = {
  /** The Azure DevOps organization; ADO is on once it's set. Empty or missing while it's off. */
  organization?: string;
  /** The ADO projects whose Work Items the Backlog lists. */
  projects: string[];
  /** The github.com repositories (`owner/repo`) whose issues the Backlog lists; GitHub is on once there's one. */
  repositories: string[];
  /** The most Runs that execute at once; any more wait their turn. */
  runLimit: number;
  /**
   * The tag that marks a Work Item as ready for Claude, as an ADO tag or a GitHub label; a Lined Up Work Item enters its
   * Pipeline only once it has it.
   */
  readyTag: string;
  /** How many minutes apart the board checks its Trackers on its own, as Refresh does. */
  pollInterval: number;
  /** Whether this Instance plays the Chime when a Run waits on the user with a Question or an Approval. */
  chime: boolean;
  /** How many minutes apart the Chime plays again while a Question or Approval is pending. */
  chimeInterval: number;
  /** The earliest creation date a Work Item can have to show in the Backlog. */
  creationCutoff: CreationCutoff;
  /** The ADO States, by Work Item type, that count as done for a Predecessor even though its process counts them as in progress. */
  unblockingStates: UnblockingStates;
};

/**
 * All time keeps no Work Item out of the Backlog; Last keeps out those created before the day that many days before
 * today, rolling forward each day; Custom keeps out those created before its date (`YYYY-MM-DD`).
 */
export type CreationCutoff = { kind: "all" } | { kind: "last"; days: RollingDays } | { kind: "custom"; date: string };

/** The day counts a rolling Creation Cutoff offers. */
export const ROLLING_DAYS = [7, 30, 90] as const;
export type RollingDays = (typeof ROLLING_DAYS)[number];

export const DEFAULT_RUN_LIMIT = 10;
export const DEFAULT_READY_TAG = "ready-for-agent";
export const DEFAULT_POLL_INTERVAL = 5;
export const DEFAULT_CHIME_INTERVAL = 2;

export const NO_ORGANIZATION = "Set your Azure DevOps organization in Settings first.";
export const NO_REPOSITORY = "Add a GitHub repository in Settings first.";
export const NO_TRACKER = "Set your Azure DevOps organization or GitHub repositories in Settings first.";

/** The JSON value stored under `key`, or null when there's none yet. */
export function readSetting<T>(db: Database, key: string): T | null {
  const row = db.query("SELECT value FROM setting WHERE key = ?").get(key) as { value: string } | null;
  return row && JSON.parse(row.value);
}

export function writeSetting(db: Database, key: string, value: unknown) {
  db.query("INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

export function readSettings(db: Database): Settings {
  return {
    organization: "",
    projects: [],
    repositories: [],
    runLimit: DEFAULT_RUN_LIMIT,
    readyTag: DEFAULT_READY_TAG,
    pollInterval: DEFAULT_POLL_INTERVAL,
    chime: true,
    chimeInterval: DEFAULT_CHIME_INTERVAL,
    creationCutoff: { kind: "all" },
    unblockingStates: {},
    ...readSetting<Partial<Settings>>(db, "ado"),
  };
}

export const writeSettings = (db: Database, settings: Settings) => writeSetting(db, "ado", settings);

/** Whether two Settings cover the same Work Items: the same organization, projects and repositories. */
export const sameScope = (a: Settings, b: Settings) =>
  a.organization === b.organization &&
  JSON.stringify(a.projects) === JSON.stringify(b.projects) &&
  JSON.stringify(a.repositories) === JSON.stringify(b.repositories);

// GitHub's rules for names: an owner is letters, digits and single hyphens, not at either end; a repository is letters,
// digits, `.`, `-` and `_`, but not `.` or `..`.
const GITHUB_REPOSITORY = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}\/(?!\.\.?$)[\w.-]{1,100}$/i;

/** The repositories, trimmed, without blanks or repeats (in any case); or the first one that isn't `owner/repo`. */
function parseRepositories(input: unknown): string[] | { error: string } {
  if (input === undefined) return [];
  if (!Array.isArray(input) || !input.every(r => typeof r === "string")) return { error: "GitHub repositories must be a list of owner/repo names." };
  const repositories = new Map<string, string>();
  for (const entry of input.map(r => r.trim()).filter(Boolean)) {
    if (!GITHUB_REPOSITORY.test(entry)) return { error: `"${entry}" isn't a GitHub repository. Enter it as owner/repo, as in github.com/owner/repo.` };
    if (!repositories.has(entry.toLowerCase())) repositories.set(entry.toLowerCase(), entry);
  }
  return [...repositories.values()];
}

/** The calendar day `date` falls on in this machine's time zone, as `YYYY-MM-DD`. */
export const localDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** The start of the calendar day `YYYY-MM-DD` in this machine's time zone; the reverse of `localDay`. */
export const fromLocalDay = (value: string) => {
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, day);
};

/** Whether `value` is a real calendar day written as `YYYY-MM-DD`. */
const isCalendarDay = (value: unknown): value is string =>
  // A day past its month's end rolls over into the next.
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && localDay(fromLocalDay(value)) === value;

const isRollingDays = (value: unknown): value is RollingDays => ROLLING_DAYS.includes(value as RollingDays);

function parseCreationCutoff(input: unknown): CreationCutoff | { error: string } {
  if (input === undefined) return { kind: "all" };
  const { kind, days, date } = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (kind === "all") return { kind };
  if (kind === "last") {
    if (!isRollingDays(days)) return { error: "The Creation Cutoff can be the last 7, 30 or 90 days." };
    return { kind, days };
  }
  if (kind !== "custom") return { error: "Choose the Creation Cutoff: All time, the last 7, 30 or 90 days, or Custom." };
  if (!isCalendarDay(date)) return { error: "Enter the Creation Cutoff's date." };
  // Dates written alike compare in date order.
  if (date > localDay(new Date())) return { error: "The Creation Cutoff can't be later than today." };
  return { kind, date };
}

/** The Unblocking States, each name trimmed, without blanks or repeats, and without types left with none. */
function parseUnblockingStates(input: unknown): { unblockingStates: UnblockingStates } | { error: string } {
  if (input === undefined) return { unblockingStates: {} };
  const invalid = { error: "Unblocking States must be lists of State names, by Work Item type." };
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid;
  const parsed: UnblockingStates = {};
  for (const [type, states] of Object.entries(input)) {
    if (!Array.isArray(states) || !states.every(s => typeof s === "string")) return invalid;
    const names = [...new Set(states.map(s => s.trim()).filter(Boolean))];
    if (names.length) parsed[type] = names;
  }
  return { unblockingStates: parsed };
}

const isWholeNumberFromOne = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1;

/** Validates and normalises user input, returning a message for the UI when it can't be saved. */
export function parseSettings(input: unknown): Settings | { error: string } {
  const { organization = "", projects = [], runLimit, readyTag, pollInterval, chime = true, chimeInterval = DEFAULT_CHIME_INTERVAL, ...rest } = (input ?? {}) as Record<string, unknown>;
  if (typeof organization !== "string") return { error: "Enter an Azure DevOps organization." };
  const repositories = parseRepositories(rest.repositories);
  if ("error" in repositories) return repositories;
  // A Tracker is on once its scope is set; at least one must be.
  if (!organization.trim() && !repositories.length) return { error: "Enter an Azure DevOps organization, or at least one GitHub repository." };
  if (!Array.isArray(projects) || !projects.every(p => typeof p === "string")) {
    return { error: "Projects must be a list of project names." };
  }
  if (!isWholeNumberFromOne(runLimit)) {
    return { error: "The Run Limit must be a whole number, 1 or more." };
  }
  // ADO tags can't contain a semicolon: it separates them.
  if (typeof readyTag !== "string" || !readyTag.trim() || readyTag.includes(";")) {
    return { error: "Enter the Ready Tag, a single Azure DevOps tag or GitHub label." };
  }
  if (!isWholeNumberFromOne(pollInterval)) {
    return { error: "The Poll Interval must be a whole number of minutes, 1 or more." };
  }
  if (typeof chime !== "boolean") return { error: "Say whether this Instance plays the Chime." };
  if (!isWholeNumberFromOne(chimeInterval)) {
    return { error: "The Chime Interval must be a whole number of minutes, 1 or more." };
  }
  const creationCutoff = parseCreationCutoff(rest.creationCutoff);
  if ("error" in creationCutoff) return creationCutoff;
  // Wrapped, since a Work Item type could be called "error".
  const unblocking = parseUnblockingStates(rest.unblockingStates);
  if ("error" in unblocking) return unblocking;
  return {
    organization: organization.trim(),
    projects: [...new Set(projects.map(p => p.trim()).filter(Boolean))],
    repositories,
    runLimit,
    readyTag: readyTag.trim(),
    pollInterval,
    chime,
    chimeInterval,
    creationCutoff,
    unblockingStates: unblocking.unblockingStates,
  };
}
