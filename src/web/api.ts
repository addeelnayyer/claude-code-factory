// Typed client for the server's REST API (Hono's RPC client) and its SSE stream.
import { DetailedError, hc, parseResponse, type ClientResponse } from "hono/client";
import type { AppType } from "../server/app.ts";
import type { AppEvent } from "../server/events.ts";
import type { BucketInput, CopyInput, PipelineInput } from "../server/pipelines.ts";
import type { PushSubscription } from "../server/push/sender.ts";
import type { LineUpInput } from "../server/lined-up.ts";
import type { RepoBindingInput } from "../server/repo-bindings.ts";
import type { Settings } from "../server/settings.ts";
import type { Nudge } from "../server/nudges.ts";
import type { Tracker } from "../server/tracker.ts";
import type { FolderLosses } from "../server/work-item-folder.ts";

export type { ResolvedCutoff, Backlog, BacklogFilter, BacklogOrder, BacklogWorkItem } from "../server/backlog.ts";
export type { LinedUp } from "../server/lined-up.ts";
export type { Arrival, ArrivalGroup } from "../server/arrivals.ts";
export type { Approval, BoardWorkItem, Bucket, Pipeline, ProjectState, RunBrief, RunStatus } from "../server/board.ts";
import type { Answer } from "../server/approvals.ts";
export type { Answer };
export type { AskedQuestion, Choice, PendingQuestion } from "../server/questions.ts";
export type { Run, RunWithLog, WorkItemRuns, WorkItemTotals } from "../server/runs.ts";
export type { RunTokens } from "../server/run-tokens.ts";
export type { Nudge } from "../server/nudges.ts";
export type { WorktreeChanges } from "../server/stopped-changes.ts";
export type { FolderLosses } from "../server/work-item-folder.ts";
export type { BucketInput, PromptOptions } from "../server/pipelines.ts";
export type { ClaudeModel } from "../server/claude/models.ts";
export type { RepoBinding, RepoBindingInput } from "../server/repo-bindings.ts";
export type { Settings } from "../server/settings.ts";
export type { UsageLimit, UsageWindow } from "../server/usage-limit.ts";
export type { TrackerConnection } from "../server/tracker-connection.ts";
export type { ClaudeConnection } from "../server/claude-connection.ts";
export type { AllowedState, UnblockingStates, WorkItem } from "../server/tracker.ts";
export type { Children } from "../server/work-items.ts";
export type { UnblockingTypeOptions } from "../server/unblocking-states.ts";

const client = hc<AppType>("/").api;

/** Resolves to the success body, or throws an Error carrying the server's `error` message. */
async function unwrap<T extends ClientResponse<unknown>>(response: Promise<T>): ReturnType<typeof parseResponse<T>> {
  try {
    return await parseResponse<T>(response);
  } catch (e) {
    if (e instanceof DetailedError) throw new Error(e.detail?.data?.error ?? e.message);
    throw e;
  }
}

export const api = {
  instance: () => unwrap(client.instance.$get()),
  settings: () => unwrap(client.settings.$get()),
  chime: () => unwrap(client.chime.$get()),
  models: () => unwrap(client.models.$get()),
  saveSettings: (json: Settings) => unwrap(client.settings.$put({ json })),
  unblockingStateOptions: () => unwrap(client.settings["unblocking-states"].$get()),
  usageLimit: () => unwrap(client["usage-limit"].$get()),
  trackerConnections: () => unwrap(client["tracker-connections"].$get()),
  checkConnection: (tracker: Tracker) => unwrap(client["tracker-connections"][":tracker{ado|github}"].check.$post({ param: { tracker } })),
  claudeConnection: () => unwrap(client["claude-connection"].$get()),
  checkClaudeConnection: () => unwrap(client["claude-connection"].check.$post()),
  backlog: (query: Record<string, string | string[] | undefined>) => unwrap(client.backlog.$get({ query })),
  refreshBacklog: () => unwrap(client.backlog.refresh.$post()),
  lineUp: (json: LineUpInput) => unwrap(client.backlog["lined-up"].$put({ json })),
  arrivals: (query: Record<string, string | undefined>) => unwrap(client.arrivals.$get({ query })),
  passArrivals: (workItemIds: number[]) => unwrap(client.arrivals.pass.$post({ json: { workItemIds } })),
  adoRepos: (project: string) => unwrap(client.ado.repos.$get({ query: { project } })),
  repoBindings: () => unwrap(client["repo-bindings"].$get()),
  createRepoBinding: (json: RepoBindingInput) => unwrap(client["repo-bindings"].$post({ json })),
  updateRepoBinding: (id: number, json: RepoBindingInput) =>
    unwrap(client["repo-bindings"][":id{[0-9]+}"].$put({ param: { id: String(id) }, json })),
  repoBindingStates: (id: number) => unwrap(client["repo-bindings"][":id{[0-9]+}"].states.$get({ param: { id: String(id) } })),
  deleteRepoBinding: (id: number) => unwrap(client["repo-bindings"][":id{[0-9]+}"].$delete({ param: { id: String(id) } })),
  board: () => unwrap(client.board.$get()),
  createPipeline: (json: PipelineInput) => unwrap(client.pipelines.$post({ json })),
  copyPipeline: (id: number, json: CopyInput) => unwrap(client.pipelines[":id{[0-9]+}"].copy.$post({ param: { id: String(id) }, json })),
  deletePipeline: (id: number) => unwrap(client.pipelines[":id{[0-9]+}"].$delete({ param: { id: String(id) } })),
  pipelineStates: (pipelineId: number) => unwrap(client.pipelines[":id{[0-9]+}"].states.$get({ param: { id: String(pipelineId) } })),
  addBucket: (pipelineId: number, json: BucketInput) =>
    unwrap(client.pipelines[":id{[0-9]+}"].buckets.$post({ param: { id: String(pipelineId) }, json })),
  updateBucket: (id: number, json: BucketInput) => unwrap(client.buckets[":id{[0-9]+}"].$put({ param: { id: String(id) }, json })),
  reorderBucket: (id: number, position: number) =>
    unwrap(client.buckets[":id{[0-9]+}"].position.$put({ param: { id: String(id) }, json: { position } })),
  saveAllowlist: (bucketId: number, patterns: string[]) =>
    unwrap(client.buckets[":id{[0-9]+}"].allowlist.$put({ param: { id: String(bucketId) }, json: { patterns } })),
  reviewAllowlist: (bucketId: number, patterns: string[]) =>
    unwrap(client.buckets[":id{[0-9]+}"].allowlist.review.$post({ param: { id: String(bucketId) }, json: { patterns } })),
  proposeAllowlist: (bucketId: number) => unwrap(client.buckets[":id{[0-9]+}"].allowlist.proposal.$post({ param: { id: String(bucketId) } })),
  answerApproval: (id: number, decision: Answer) =>
    unwrap(client.approvals[":id{[0-9]+}"].$post({ param: { id: String(id) }, json: { decision } })),
  /** `answers` maps each question's text to the labels picked, or Other text. */
  answerQuestion: (id: number, answers: Record<string, string[]>) =>
    unwrap(client.questions[":id{[0-9]+}"].answer.$post({ param: { id: String(id) }, json: { answers } })),
  skipQuestion: (id: number, note: string) => unwrap(client.questions[":id{[0-9]+}"].skip.$post({ param: { id: String(id) }, json: { note } })),
  deleteBucket: (id: number) => unwrap(client.buckets[":id{[0-9]+}"].$delete({ param: { id: String(id) } })),
  moveWorkItem: (workItemId: number, bucketId: number) =>
    unwrap(client["work-items"][":id{[0-9]+}"].placement.$put({ param: { id: String(workItemId) }, json: { bucketId } })),
  retry: (workItemId: number) => unwrap(client["work-items"][":id{[0-9]+}"].retry.$post({ param: { id: String(workItemId) } })),
  stop: (workItemId: number) => unwrap(client["work-items"][":id{[0-9]+}"].stop.$post({ param: { id: String(workItemId) } })),
  /** Sends a Nudge to the Work Item's running Run, heard Next or Now. */
  nudge: (workItemId: number, text: string, timing: Nudge["timing"]) =>
    unwrap(client["work-items"][":id{[0-9]+}"].nudges.$post({ param: { id: String(workItemId) }, json: { text, timing } })),
  /** Withdraws a waiting Nudge, so Claude never hears it. */
  withdrawNudge: (workItemId: number, nudgeId: number) =>
    unwrap(
      client["work-items"][":id{[0-9]+}"].nudges[":nudgeId{[0-9]+}"].withdraw.$post({ param: { id: String(workItemId), nudgeId: String(nudgeId) } }),
    ),
  changes: (workItemId: number) => unwrap(client["work-items"][":id{[0-9]+}"].changes.$get({ param: { id: String(workItemId) } })),
  discardChanges: (workItemId: number) =>
    unwrap(client["work-items"][":id{[0-9]+}"].changes.discard.$post({ param: { id: String(workItemId) } })),
  commitWip: (workItemId: number) => unwrap(client["work-items"][":id{[0-9]+}"].changes.commit.$post({ param: { id: String(workItemId) } })),
  cleanUpLosses: (workItemId: number) =>
    unwrap(client["work-items"][":id{[0-9]+}"]["clean-up"].$get({ param: { id: String(workItemId) } })),
  /** Clean Up, confirming the loss of what the losses preview showed. */
  cleanUp: (workItemId: number, confirmed: FolderLosses) =>
    unwrap(client["work-items"][":id{[0-9]+}"]["clean-up"].$post({ param: { id: String(workItemId) }, json: confirmed })),
  runs: (workItemId: number) => unwrap(client["work-items"][":id{[0-9]+}"].runs.$get({ param: { id: String(workItemId) } })),
  children: (workItemId: number) => unwrap(client["work-items"][":id{[0-9]+}"].children.$get({ param: { id: String(workItemId) } })),
  states: (workItemId: number) => unwrap(client["work-items"][":id{[0-9]+}"].states.$get({ param: { id: String(workItemId) } })),
  changeState: (workItemId: number, state: string) =>
    unwrap(client["work-items"][":id{[0-9]+}"].state.$put({ param: { id: String(workItemId) }, json: { state } })),
  run: (id: number) => unwrap(client.runs[":id{[0-9]+}"].$get({ param: { id: String(id) } })),
  dismiss: (runId: number) => unwrap(client.runs[":id{[0-9]+}"].dismiss.$post({ param: { id: String(runId) } })),
  pushKey: () => unwrap(client.push.key.$get()),
  subscribePush: (json: PushSubscription) => unwrap(client.push.subscriptions.$post({ json })),
};

let source: EventSource | null = null;

type EventData<T extends AppEvent["type"]> = Extract<AppEvent, { type: T }>["data"];

/** Subscribes to one type of server event over the shared SSE stream; returns an unsubscribe function. */
export function onServerEvent<T extends AppEvent["type"]>(type: T, listener: (data: EventData<T>) => void): () => void {
  source ??= new EventSource("/api/events"); // reconnects by itself
  const handle = (e: Event) => listener(JSON.parse((e as MessageEvent<string>).data));
  source.addEventListener(type, handle);
  return () => source?.removeEventListener(type, handle);
}
