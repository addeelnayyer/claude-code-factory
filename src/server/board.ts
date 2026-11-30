// The Board's rules, as pure functions over a snapshot of the Pipelines. No I/O, so the web client uses them too.
import { TRACKER_NAMES, type Tracker, type WorkItem, type WorkItemTypeStates } from "./tracker.ts";

/**
 * A queued Run is waiting for a free slot under the Run limit; one awaiting approval or an answer is running but waiting
 * on the user, for an Approval or a Question (which wins when it waits on both).
 */
export type RunStatus = "queued" | "running" | "awaiting_approval" | "awaiting_answer" | "finished" | "failed" | "interrupted" | "stopped";

/** The statuses of a Run whose Claude process is going, even if it's waiting on the user. Each takes a slot under the Run Limit. */
export const STARTED_STATUSES: RunStatus[] = ["running", "awaiting_approval", "awaiting_answer"];
/** STARTED_STATUSES as an SQL list, for `status IN ${STARTED_SQL}`. */
export const STARTED_SQL = `(${STARTED_STATUSES.map(s => `'${s}'`).join(", ")})`;

/** The SQL that the Run whose status is `column` is active: queued or started. */
export const activeSql = (column = "status") => `(${column} = 'queued' OR ${column} IN ${STARTED_SQL})`;

/** A Run that hasn't ended: it's queued, running, or awaiting approval or an answer. */
export const isActive = (status: RunStatus | undefined) => status === "queued" || (!!status && STARTED_STATUSES.includes(status));

/** A Run that ended without finishing, so its Bucket can be retried. */
export const needsRetry = (status: RunStatus | undefined) => status === "failed" || status === "interrupted" || status === "stopped";

/** A tool call Claude asked the user about during a Run. */
export type Approval = {
  id: number;
  runId: number;
  toolName: string;
  input: Record<string, unknown>;
  /** What Approve adds to the Bucket's Allowlist. */
  pattern: string;
  /** Null until the user answers. */
  /** Abandoned when Claude asked as a Now Nudge cut its turn short. */
  decision: "approved" | "denied" | "abandoned" | null;
  requestedAt: string;
};

/** A pending Question as its Run's card shows it: its first choice's text, and how many more choices it has. */
export type QuestionBrief = { text: string; more: number };

/** A Run as the board shows it on its Work Item's card, with the requests it's waiting on. */
export type RunBrief = {
  id: number;
  status: RunStatus;
  lastLine: string | null;
  approvals: Approval[];
  /** What the Run's oldest pending Question asks. */
  question: QuestionBrief | null;
  /** The Run was stopped and left uncommitted changes in the worktree; until they're discarded or committed, the Work Item is locked. */
  dirty: boolean;
  /** The user Dismissed it from the Inbox; it stays out only while its Bucket is its Pipeline's last. */
  dismissed: boolean;
};

export type BoardWorkItem = WorkItem & {
  /** The latest Run in the Bucket the Work Item is in now; null before one starts there. */
  run: RunBrief | null;
  /** Clean Up is deleting its folder and branch; until it ends, the Work Item is locked. */
  cleaningUp: boolean;
  /** ADO no longer returns it (it's closed, reassigned or outside Settings' projects); it stays only because it's in a Pipeline. */
  outOfScope: boolean;
  /** The Inbox group its latest Run puts it in, or null when that Run needs nothing from the user. */
  inbox: InboxGroup | null;
};

/**
 * Why a Work Item is in the Inbox: its latest Run awaits approval, failed (or was interrupted or stopped), finished with a
 * next Bucket to advance into, or finished in its Pipeline's last Bucket.
 */
export type InboxGroup = "awaiting_approval" | "failed" | "ready_to_advance" | "end_of_pipeline";

/** The Inbox group of a Work Item whose latest Run is `run`, in a Bucket that is or isn't its Pipeline's last. */
export function inboxGroupOf(run: Pick<RunBrief, "status" | "approvals" | "dismissed"> | null, inLastBucket: boolean): InboxGroup | null {
  // Only Approvals: a Run's Question is answered in the Question dialog, though the Run may wait on both.
  if (run?.approvals.length) return "awaiting_approval";
  if (needsRetry(run?.status)) return "failed";
  if (run?.status === "finished") return !inLastBucket ? "ready_to_advance" : run.dismissed ? null : "end_of_pipeline";
  return null;
}

/** The effort levels a Prompt Bucket can set, lowest first. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** A new Prompt Bucket's options: Claude Code's own model and effort, and no results posted. */
export const DEFAULT_PROMPT_OPTIONS = { model: null, effort: null, postResult: false } as const;

/** A Prompt Bucket runs Claude and never changes ADO; a Status Bucket sets one ADO state and runs nothing (ADR-0001). */
export type Bucket = { id: number; name: string; workItems: BoardWorkItem[] } & (
  | {
      kind: "prompt";
      /** Null until the Prompt is written; until then the Bucket accepts no Work Items. */
      prompt: string | null;
      /** Tool patterns its Runs may use without asking. */
      allowlist: string[];
      /** The Allowlist review its current Prompt waits on; null once reviewed (or while there's no Prompt). */
      review: AllowlistReview | null;
      /** The Claude model its Runs use, such as `opus`; null for Claude Code's own default. */
      model: string | null;
      /** The effort its Runs use; null for Claude Code's own default. */
      effort: Effort | null;
      /** Whether each finished Run's result is posted to the Work Item as a comment in its Tracker. */
      postResult: boolean;
    }
  | {
      kind: "status";
      /** The State, from the Pipeline's project in its Tracker, that moving a Work Item in sets. */
      state: string;
    }
);

/**
 * Saving a Prompt asks Claude to propose an Allowlist for it. Until the user reviews the proposal (or, when Claude
 * couldn't propose, the baseline), the Bucket accepts no Work Items.
 */
export type AllowlistReview =
  | { status: "proposing" }
  | { status: "proposed"; entries: ReviewEntry[] }
  | { status: "failed"; error: string; entries: ReviewEntry[] };

export type ReviewStatus = AllowlistReview["status"];

/** One tool pattern offered for review. */
export type ReviewEntry = {
  pattern: string;
  /** Claude proposed it, and it isn't in the baseline or already allowed. */
  proposed: boolean;
};

export type Pipeline = {
  id: number;
  name: string;
  repoBindingId: number;
  /** The Repo Binding's Tracker, and its project, repo and base branch there. */
  tracker: Tracker;
  project: string;
  repo: string;
  baseBranch: string;
  /** In order: Work Items move only forward, one Bucket at a time. */
  buckets: Bucket[];
};

/** Why `item` can't move into the Bucket `bucketId`, or null when it can. */
export function checkMove(pipelines: Pipeline[], item: Pick<WorkItem, "id" | "number" | "tracker" | "project">, bucketId: number): string | null {
  const target = pipelines.find(p => p.buckets.some(b => b.id === bucketId));
  if (!target) return BUCKET_NOT_FOUND;
  const to = target.buckets.findIndex(b => b.id === bucketId);

  const elsewhere = checkProject(target, item);
  if (elsewhere) return elsewhere;
  const current = placementOf(pipelines, item.id);
  if (current && current.pipeline !== target) {
    return `#${item.number} is already in ${current.pipeline.name}. A Work Item can be in only one Pipeline.`;
  }
  if (!current) {
    if (to !== 0) return `Work Items enter ${target.name} at its first Bucket, ${target.buckets[0]!.name}.`;
  } else {
    const from = current.pipeline.buckets[current.index]!;
    const locked = checkInScope(from, item.id, "move") ?? checkUnlocked(from, item.id);
    if (locked) return locked;
    if (to !== current.index + 1) {
      const next = target.buckets[current.index + 1];
      if (to === current.index) return `#${item.number} is already in ${target.buckets[to]!.name}.`;
      if (!next) return `#${item.number} is in ${target.name}'s last Bucket, so it can't move further.`;
      return `#${item.number} can only move to the next Bucket, ${next.name}.`;
    }
  }
  return checkEnabled(target.buckets[to]!);
}

/**
 * Why `item` can't go into `pipeline`, or null when it can: a Pipeline works only in its own Tracker's project (in any
 * case, as ADO and GitHub names are).
 */
export function checkProject(pipeline: Pick<Pipeline, "name" | "tracker" | "project">, item: Pick<WorkItem, "id" | "number" | "tracker" | "project">): string | null {
  if (item.tracker !== pipeline.tracker) {
    return `#${item.number} is in ${TRACKER_NAMES[item.tracker]}, but ${pipeline.name} works in ${TRACKER_NAMES[pipeline.tracker]}.`;
  }
  if (item.project.toLowerCase() === pipeline.project.toLowerCase()) return null;
  // A GitHub project is a repository, named `owner/repo`.
  const where = item.tracker === "github" ? item.project : `the ${item.project} project`;
  return `#${item.number} is in ${where}, but ${pipeline.name} works in ${pipeline.project}.`;
}

/**
 * Why a Lined Up Work Item can't enter `pipeline` yet, or null when it can: it needs the Ready Tag (an ADO tag or a GitHub
 * label, in any case, as ADO compares tags), no open Predecessors and a first Bucket that accepts it.
 */
export function checkIntake(
  pipelines: Pipeline[],
  pipeline: Pipeline,
  item: Pick<WorkItem, "id" | "number" | "tracker" | "project" | "tags" | "predecessors">,
  readyTag: string,
): string | null {
  if (!hasReadyTag(item, readyTag)) return `It doesn't have the ${readyTag} ${tagWord(item)} yet.`;
  if (item.predecessors.length) return `It's ${blockedBy(item)}.`;
  const first = pipeline.buckets[0];
  if (!first) return `${pipeline.name} has no Buckets yet.`;
  return checkMove(pipelines, item, first.id);
}

/** Why an Arrival would wait in the Backlog if it were Lined Up, whichever Pipeline it's for, or null when nothing would hold it back. */
export function whyItWouldWait(item: Pick<WorkItem, "tracker" | "tags" | "predecessors">, readyTag: string): string | null {
  const reasons = [
    ...(hasReadyTag(item, readyTag) ? [] : [`No ${readyTag} ${tagWord(item)}`]),
    ...(item.predecessors.length ? [blockedBy(item)] : []),
  ];
  return reasons.join("; ") || null;
}

const hasReadyTag = (item: Pick<WorkItem, "tags">, readyTag: string) => item.tags.some(t => t.toLowerCase() === readyTag.toLowerCase());

/** What the Ready Tag is called in the Work Item's Tracker. */
const tagWord = (item: Pick<WorkItem, "tracker">) => (item.tracker === "github" ? "label" : "tag");

/**
 * What to confirm before `item` enters a Pipeline from the Backlog while it's Blocked, naming its open Predecessors; null
 * when it isn't Blocked or is already in a Pipeline. The server accepts the move either way.
 */
export function blockedMoveQuestion(pipelines: Pipeline[], item: Pick<WorkItem, "id" | "number" | "predecessors">): string | null {
  if (!item.predecessors.length || placementOf(pipelines, item.id)) return null;
  return `#${item.number} is Blocked by its open Predecessors:\n${namePredecessors(item).join("\n")}\n\nMove it into the Pipeline anyway?`;
}

/** Each of the Work Item's open Predecessors as "#id title". */
const namePredecessors = (item: Pick<WorkItem, "predecessors">) => item.predecessors.map(p => `#${p.id} ${p.title ?? UNREADABLE}`);

const blockedBy = (item: Pick<WorkItem, "predecessors">) => `Blocked by ${namePredecessors(item).join(", ")}`;

/** Stands in for the title of a Predecessor the user can't read in ADO. */
export const UNREADABLE = "(you can't read it in Azure DevOps)";

/** Why `bucket` accepts no Work Items: it's a Prompt Bucket without a Prompt, or whose Allowlist awaits review. */
export function checkEnabled(bucket: Bucket): string | null {
  if (bucket.kind !== "prompt") return null;
  if (bucket.prompt === null) return `${bucket.name} has no Prompt yet. Write one to enable it.`;
  if (bucket.review?.status === "proposing") return `Claude is still proposing an Allowlist for ${bucket.name}'s Prompt. Review it to enable the Bucket.`;
  if (bucket.review) return `${bucket.name}'s Allowlist hasn't been reviewed for its Prompt. Review it to enable the Bucket.`;
  return null;
}

export const BUCKET_NOT_FOUND = "That Bucket doesn't exist.";

/**
 * Why Work Item `id` in `bucket` can't move or start a Run: it isn't idle, or a stopped Run left uncommitted changes.
 */
function checkUnlocked(bucket: Bucket, id: number): string | null {
  const dirty = bucket.workItems.find(w => w.id === id)?.run?.dirty;
  return checkIdle(bucket, id) ?? (dirty ? lockedByChanges(bucket, id, "") : null);
}

/** Why Work Item `id` in `bucket` isn't idle: Clean Up is under way, or a Run is running or queued there. */
function checkIdle(bucket: Bucket, id: number): string | null {
  const item = bucket.workItems.find(w => w.id === id);
  if (item?.cleaningUp) return `#${item.number} is being cleaned up. Wait for Clean Up to end.`;
  const run = item?.run;
  if (isActive(run?.status)) return `#${item!.number} has a Run ${run!.status === "queued" ? "waiting" : "in progress"} in ${bucket.name}. Wait for it to end.`;
  return null;
}

const lockedByChanges = (bucket: Bucket, id: number, consequence: string) =>
  `#${numberIn(bucket, id)} has uncommitted changes from its stopped Run in ${bucket.name}${consequence}. Discard them or commit them as WIP first.`;

/** Why `bucket`'s Prompt can't be changed, or null when it can: not while a Work Item in it is locked by uncommitted changes. */
export function checkPromptChange(bucket: Bucket): string | null {
  const locked = bucket.workItems.find(w => w.run?.dirty);
  return locked ? lockedByChanges(bucket, locked.id, ", so its Prompt can't change") : null;
}

/** Why Work Item `id` can't start another Run in its current Bucket, or null when it can (Retry). */
export function checkRetry(pipelines: Pipeline[], id: number): string | null {
  const placement = placementOf(pipelines, id);
  if (!placement) return `#${id} isn't in a Pipeline.`;
  const bucket = placement.pipeline.buckets[placement.index]!;
  if (bucket.kind === "status") return `${bucket.name} is a Status Bucket, so it has no Run to retry.`;
  return checkInScope(bucket, id, "run again") ?? checkEnabled(bucket) ?? checkUnlocked(bucket, id);
}

/**
 * Why Work Item `id` in `bucket` can't `action`: it's out of scope in its Tracker, where a move or Run could still set its State or
 * post to it though it's closed or no longer the user's.
 */
function checkInScope(bucket: Bucket, id: number, action: string): string | null {
  const item = bucket.workItems.find(w => w.id === id)!;
  return item.outOfScope ? `#${item.number} is out of scope in ${TRACKER_NAMES[item.tracker]}, so it can't ${action}. Clean it Up instead.` : null;
}

/** The number Work Item `id` in `bucket` has in its Tracker. */
const numberIn = (bucket: Bucket, id: number) => bucket.workItems.find(w => w.id === id)!.number;

/**
 * Why Work Item `id` can't be cleaned up, or null when it can: from any Bucket, with no Run active. Uncommitted changes
 * from a stopped Run don't stop it, as Clean Up deletes them.
 */
export function checkCleanUp(pipelines: Pipeline[], id: number): string | null {
  const placement = placementOf(pipelines, id);
  if (!placement) return `#${id} isn't in a Pipeline.`;
  return checkIdle(placement.pipeline.buckets[placement.index]!, id);
}

/** The Pipeline and Bucket position that hold Work Item `id`, or null when it's in the Backlog. */
export function placementOf(pipelines: Pipeline[], id: number): { pipeline: Pipeline; index: number } | null {
  for (const pipeline of pipelines) {
    const index = pipeline.buckets.findIndex(b => b.workItems.some(w => w.id === id));
    if (index >= 0) return { pipeline, index };
  }
  return null;
}

/**
 * Why the Run `runId` can't be Dismissed, or null when it can: it must be its Work Item's latest Run and have finished in
 * its Pipeline's last Bucket. One already Dismissed there can be again, changing nothing.
 */
export function checkDismiss(pipelines: Pipeline[], runId: number): string | null {
  for (const pipeline of pipelines) {
    for (const bucket of pipeline.buckets) {
      const item = bucket.workItems.find(w => w.run?.id === runId);
      if (!item) continue;
      const atTheEnd = item.inbox === "end_of_pipeline" || (item.run!.dismissed && item.inbox === null);
      return atTheEnd ? null : `#${item.number}'s Run in ${bucket.name} didn't finish in the last Bucket of ${pipeline.name}, so it can't be Dismissed.`;
    }
  }
  return "That Run isn't its Work Item's latest, so there's nothing to Dismiss.";
}

export const PROMPT_TOKEN = "{workItem}";

/** The Prompt as Claude receives it: each Prompt Token replaced by the Work Item's URL. */
export const renderPrompt = (prompt: string, workItem: Pick<WorkItem, "url">) => prompt.replaceAll(PROMPT_TOKEN, workItem.url);

/** Why `prompt` can't be saved, or null when every `{token}` in it is a Prompt Token. */
export function checkPrompt(prompt: string): string | null {
  const unknown = prompt.match(/\{[^{}]*\}/g)?.find(token => token !== PROMPT_TOKEN);
  return unknown ? `${unknown} isn't a Prompt Token. The only one is ${PROMPT_TOKEN}.` : null;
}

/**
 * Risky things a shell command can do: `matches` spots them in a command. A prefix pattern could grow into them when it
 * starts one of the commands in `starts`, or when one of the `tails` added to it makes a risky command.
 */
const SHELL_RISKS = [
  { reason: "Pushes to the remote.", matches: (command: string) => /\bgit\s+(-[cC]\s+\S+\s+)*push\b/.test(command), starts: ["git push"], tails: ["push"] },
  {
    reason: "Deletes files or branches.",
    matches: (command: string) =>
      /(^|[\s;&|(])(rm|rmdir|unlink)\s|\bgit\s+(rm|clean)\b|\bgit\s+branch\s+(-d|-D|--delete)\b|\bgit\s+reset\s+--hard\b|\bgit\s+(stash\s+(drop|clear)|worktree\s+remove|checkout\s+--)(\s|$)|\bfind\b.*\s-delete\b/.test(command),
    starts: ["rm ", "rmdir ", "unlink ", "git rm", "git clean", "git branch -D", "git reset --hard", "git stash drop", "git worktree remove"],
    tails: [],
  },
  {
    reason: "Changes Azure DevOps.",
    matches: (command: string) =>
      (/\baz\s+(boards|repos|pipelines|devops)\b/.test(command) && !/\s(show|list|query)\b/.test(command)) ||
      (/\bcurl\b.*dev\.azure\.com/.test(command) && /(-X\s*|--request\s+)(POST|PUT|PATCH|DELETE)\b|\s(-d|--data\S*)\s/i.test(command)),
    starts: ["az boards", "az repos", "az pipelines", "az devops", "curl -X POST https://dev.azure.com"],
    tails: ["-X POST"],
  },
  {
    reason: "Changes GitHub.",
    matches: (command: string) => {
      if (/\bgh\s+((-R|--repo)[\s=]+\S+\s+)?(issue\s+(create|edit|close|reopen|comment|delete|transfer)|pr\s+(create|merge|close|reopen|comment|review|edit)|release\s+(create|edit|delete))\b/.test(command)) return true;
      if (!/\bgh\s+api\b/.test(command)) return false;
      // `gh api` reads with GET unless given another method, or fields to send, which make it POST.
      const methods = [...command.matchAll(/\s(?:-X\s*|--method[\s=]+)(\w+)/g)].map(m => m[1]!.toUpperCase());
      return methods.length ? methods.some(m => m !== "GET") : /\s(-[fF]|--field|--raw-field|--input)(\s|=|$)/.test(command);
    },
    starts: ["gh issue create", "gh issue edit", "gh issue close", "gh issue comment", "gh pr create", "gh pr merge", "gh pr review", "gh release create", "gh api -X POST"],
    tails: ["issue create", "-X POST"],
  },
];

/** Why allowing the tool pattern is risky (pushes, deletions, ADO or GitHub changes), or null when it isn't. */
export function riskOf(pattern: string): string | null {
  const bash = /^Bash(?:\((.*)\))?$/s.exec(pattern.trim());
  if (bash) {
    const inner = (bash[1] ?? "").trim();
    // `Bash(npm test:*)` and `Bash(npm test *)` allow every command that starts with `npm test`.
    const prefix = inner.endsWith("*") ? inner.replace(/\s*:?\s*\*$/, "") : null;
    if (prefix === "" || !inner) return "Runs any shell command, including pushes and deletions.";
    const command = prefix ?? inner;
    const reasons = SHELL_RISKS.filter(
      r =>
        r.matches(command) ||
        (prefix !== null && (r.starts.some(s => s.startsWith(prefix)) || r.tails.some(t => r.matches(`${prefix} ${t}`)))),
    ).map(r => r.reason);
    return reasons.length ? reasons.join(" ") : null;
  }
  // An MCP tool of an Azure DevOps server changes ADO, unless its name says it only reads.
  const [mcp, server, ...tool] = pattern.trim().split("__");
  if (mcp === "mcp" && server && /azure|devops|\bado\b/i.test(server)) {
    const name = tool.join("__");
    return name && name !== "*" && /(^|_)(get|list|search|read|query|show)(_|$)/i.test(name) ? null : "Changes Azure DevOps.";
  }
  return null;
}

/** A State of the Pipeline's project, as offered for a Status Bucket. */
export type ProjectState = {
  name: string;
  /** Which Work Item types don't have this State, so can't move into a Status Bucket that sets it; null when all do. */
  warning: string | null;
};

/** Every State of the project's Work Item types, in process order, each warning when some type doesn't have it. */
export function projectStates(types: WorkItemTypeStates[]): ProjectState[] {
  return [...new Set(types.flatMap(t => t.states))].map(name => {
    const missing = types.filter(t => !t.states.includes(name)).map(t => t.type);
    return {
      name,
      warning: missing.length ? `${name} isn't a state of ${listOf(missing, "or")} Work Items, so they can't move into this Bucket.` : null,
    };
  });
}

/** The words as a list joined by `conjunction`, as in "A, B or C". */
const listOf = (words: string[], conjunction: "and" | "or") =>
  words.length > 1 ? `${words.slice(0, -1).join(", ")} ${conjunction} ${words.at(-1)}` : words[0];

/** Why `bucket` can't be reordered or deleted, or null when it can: only an empty Bucket can. */
export function checkBucketEmpty(bucket: Bucket): string | null {
  const count = bucket.workItems.length;
  return count ? `${bucket.name} holds ${workItems(count)}. Only an empty Bucket can be moved or deleted.` : null;
}

/** Why `name` can't name a Pipeline, or null when it can: any name that isn't blank can. */
export const checkPipelineName = (name: string): string | null => (name.trim() ? null : "Enter a name for the Pipeline.");

/** What a Copy needs to know of the original Pipeline. */
export type CopySource = Pick<Pipeline, "name"> & { buckets: Pick<Bucket, "id" | "name" | "kind">[] };

/** The State picked for each of a copy's Status Buckets, by the original Bucket's ID. */
export type CopyStates = Record<string, string>;

/** Why `states` can't be the copy's States, or null when every Status Bucket of `pipeline` has one, and nothing else does. */
export function checkCopyStates(pipeline: CopySource, states: CopyStates): string | null {
  for (const id of Object.keys(states)) {
    const bucket = pipeline.buckets.find(b => String(b.id) === id);
    if (bucket?.kind !== "status") return `${bucket?.name ?? `Bucket ${id}`} isn't a Status Bucket of ${pipeline.name}.`;
  }
  const unpicked = unpickedStates(pipeline, states);
  return unpicked.length ? `Pick a State for ${listOf(unpicked.map(b => b.name), "and")}.` : null;
}

/** The Status Buckets of `pipeline` with no State picked for the copy yet. */
export const unpickedStates = <B extends CopySource["buckets"][number]>(pipeline: { buckets: B[] }, states: CopyStates) =>
  pipeline.buckets.filter(b => b.kind === "status" && !states[b.id]);

/** The project's State named `name`, matched case-insensitively as Azure DevOps does, spelled as the project spells it. */
export const sameState = (states: ProjectState[], name: string): string | undefined =>
  states.find(s => s.name.toLowerCase() === name.toLowerCase())?.name;

/** Why `pipeline` can't be deleted, or null when it can: only an empty Pipeline can. */
export function checkPipelineDeletion(pipeline: Pipeline): string | null {
  const count = workItemCount(pipeline);
  return count ? `${pipeline.name} holds ${workItems(count)}. Only an empty Pipeline can be deleted.` : null;
}

const workItems = (count: number) => `${count} Work Item${count === 1 ? "" : "s"}`;

/** How many Work Items are in the Pipeline. */
export const workItemCount = (pipeline: Pipeline) => pipeline.buckets.reduce((n, b) => n + b.workItems.length, 0);

/** What naming a Repo Binding takes. */
export type RepoLabelled = { tracker: Tracker; project: string; repo: string; baseBranch: string };

/** How the UI names a Repo Binding: `project/repo @ base`, or `owner/repo @ base` for a GitHub repository, its own project. */
export const repoLabel = (b: RepoLabelled) =>
  `${b.tracker === "github" ? b.repo : `${b.project}/${b.repo}`} @ ${b.baseBranch}`;

