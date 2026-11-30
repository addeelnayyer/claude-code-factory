import type { Database } from "bun:sqlite";
import { addToAllowlist, BASELINE, resetReview, reviewEntries } from "./allowlist.ts";
import { pendingApprovals } from "./approvals.ts";
import { endStaleArrivals } from "./arrivals.ts";
import { toWorkItem, type WorkItemRow } from "./backlog.ts";
import {
  BUCKET_NOT_FOUND,
  checkBucketEmpty,
  checkMove,
  checkPrompt,
  checkPromptChange,
  checkPipelineDeletion,
  checkPipelineName,
  checkCopyStates,
  EFFORTS,
  inboxGroupOf,
  projectStates,
  sameState,
  type CopySource,
  type CopyStates,
  type Effort,
  type AllowlistReview,
  type Bucket,
  type Pipeline,
  type ProjectState,
  type ReviewStatus,
  type RunBrief,
  type RunStatus,
} from "./board.ts";
import type { ModelCatalog } from "./model-catalog.ts";
import { refuse, type ChangeResult, type Refusal } from "./result.ts";
import { REPO_BINDING_NOT_FOUND } from "./repo-bindings.ts";
import { briefOf, pendingQuestions } from "./questions.ts";
import type { ProjectRef, WorkItemTypeStates } from "./tracker.ts";

/**
 * The Work Items whose Clean Up is deleting their folder and branch, for each database. They keep their placement until
 * it ends, so this lives only as long as the process does: after a restart, Clean Up can simply run again.
 */
const cleaningUp = new WeakMap<Database, Set<number>>();

/** The IDs of the Work Items being cleaned up, which the board locks; Clean Up adds and removes them. */
export function beingCleanedUp(db: Database): Set<number> {
  let ids = cleaningUp.get(db);
  if (!ids) cleaningUp.set(db, (ids = new Set()));
  return ids;
}

/** Every Pipeline, with its Buckets in order and the Work Items in each. */
export function readBoard(db: Database): Pipeline[] {
  const pipelines = db
    .query(
      `SELECT p.id, p.name, p.repo_binding_id AS repoBindingId, r.tracker, r.project, r.repo, r.base_branch AS baseBranch
       FROM pipeline p JOIN repo_binding r ON r.id = p.repo_binding_id ORDER BY p.id`,
    )
    .all() as Omit<Pipeline, "buckets">[];
  const buckets = db
    .query(
      `SELECT id, pipeline_id AS pipelineId, name, prompt, state, model, effort, post_result AS postResult, review, proposal,
         review_error AS reviewError FROM bucket ORDER BY position`,
    )
    .all() as (ReviewColumns & OptionColumns & { id: number; pipelineId: number; name: string; prompt: string | null; state: string | null })[];
  const items = db
    .query(
      `SELECT w.*, p.bucket_id AS bucketId, r.id AS runId, r.status AS runStatus, r.last_line AS runLastLine, r.dirty AS runDirty, r.dismissed_at AS runDismissedAt
       FROM placement p JOIN work_item w ON w.id = p.work_item_id
       LEFT JOIN run r ON r.id = (SELECT MAX(id) FROM run WHERE work_item_id = w.id AND bucket_id = p.bucket_id)
       ORDER BY w.id`,
    )
    .all() as (WorkItemRow & { bucketId: number; runId: number | null; runStatus: RunStatus; runLastLine: string | null; runDirty: 0 | 1; runDismissedAt: string | null })[];
  const allowlists = db.query("SELECT bucket_id AS bucketId, pattern FROM allowlist_entry WHERE bucket_id IS NOT NULL ORDER BY id").all() as { bucketId: number; pattern: string }[];

  const workItems = groupBy(items, i => i.bucketId);
  const bucketsOf = groupBy(buckets, b => b.pipelineId);
  const patternsOf = groupBy(allowlists, e => e.bucketId);
  const approvalsOf = groupBy(pendingApprovals(db), a => a.runId);
  // Oldest first, so a Run's first is the Question its card shows.
  const questionsOf = groupBy(pendingQuestions(db), q => q.runId);
  const cleaning = beingCleanedUp(db);
  return pipelines.map(p => ({
    ...p,
    buckets: (bucketsOf.get(p.id) ?? []).map(({ id, name, prompt, state, model, effort, postResult, ...review }, i, all): Bucket => {
      const inLastBucket = i === all.length - 1;
      const allowlist = (patternsOf.get(id) ?? []).map(e => e.pattern);
      return {
        id,
        name,
        ...(state === null
          ? { kind: "prompt" as const, prompt, allowlist, review: toReview(review, allowlist), model, effort, postResult: postResult === 1 }
          : { kind: "status" as const, state }),
        workItems: (workItems.get(id) ?? []).map(({ bucketId, runId, runStatus, runLastLine, runDirty, runDismissedAt, ...i }) => {
          const run: RunBrief | null =
            runId === null
              ? null
              : {
                  id: runId,
                  status: runStatus,
                  lastLine: runLastLine,
                  approvals: approvalsOf.get(runId) ?? [],
                  question: questionsOf.has(runId) ? briefOf(questionsOf.get(runId)![0]!.questions) : null,
                  dirty: runDirty === 1,
                  dismissed: runDismissedAt !== null,
                };
          return {
            ...toWorkItem(i),
            outOfScope: i.out_of_scope === 1,
            run,
            cleaningUp: cleaning.has(i.id),
            inbox: inboxGroupOf(run, inLastBucket),
          };
        }),
      };
    }),
  }));
}

type OptionColumns = { model: string | null; effort: Effort | null; postResult: 0 | 1 };

type ReviewColumns = { review: ReviewStatus | null; proposal: string | null; reviewError: string | null };

function toReview({ review, proposal, reviewError }: ReviewColumns, allowlist: string[]): AllowlistReview | null {
  if (review === null) return null;
  if (review === "proposing") return { status: review };
  const entries = reviewEntries(allowlist, proposal ? (JSON.parse(proposal) as string[]) : []);
  return review === "proposed" ? { status: review, entries } : { status: review, error: reviewError ?? "", entries };
}

function groupBy<T>(rows: T[], key: (row: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

export type PipelineInput = { name: string; repoBindingId: number };

export function parsePipeline(input: unknown): PipelineInput | { error: string } {
  const { name, repoBindingId } = (input ?? {}) as Record<string, unknown>;
  const named = parseName(name);
  if ("error" in named) return named;
  if (!Number.isInteger(repoBindingId)) return { error: "Choose a Repo Binding." };
  return { ...named, repoBindingId: repoBindingId as number };
}

/** A Pipeline's name, trimmed, or why it can't be one. */
function parseName(name: unknown): { name: string } | { error: string } {
  const text = typeof name === "string" ? name.trim() : "";
  const blank = checkPipelineName(text);
  return blank ? { error: blank } : { name: text };
}

/** Creates a Pipeline for a Repo Binding, and returns its ID. */
export function createPipeline(db: Database, { name, repoBindingId }: PipelineInput): ChangeResult<{ id: number }> {
  if (!bindingProject(db, repoBindingId)) return refuse(404, REPO_BINDING_NOT_FOUND);
  return { ok: true, ...(db.query("INSERT INTO pipeline (name, repo_binding_id) VALUES (?, ?) RETURNING id").get(name, repoBindingId) as { id: number }) };
}

/** What a Copy is given: the copy's name, the Repo Binding it's for, and the State picked for each Status Bucket. */
export type CopyInput = PipelineInput & { states: CopyStates };

export function parseCopy(input: unknown): CopyInput | { error: string } {
  const pipeline = parsePipeline(input);
  if ("error" in pipeline) return pipeline;
  const { states = {} } = (input ?? {}) as Record<string, unknown>;
  const picked = typeof states === "object" && states !== null && !Array.isArray(states) ? Object.values(states) : null;
  if (!picked?.every(s => typeof s === "string")) return { error: "Each Status Bucket's State must be text." };
  return { ...pipeline, states: states as CopyStates };
}

/** The Pipeline as a Copy sees it, its Buckets in order, or undefined when there's no such Pipeline. */
function copySource(db: Database, id: number) {
  const pipeline = db.query("SELECT name, repo_binding_id AS repoBindingId FROM pipeline WHERE id = ?").get(id) as
    | Pick<Pipeline, "name" | "repoBindingId">
    | null;
  if (!pipeline) return undefined;
  const buckets = (db.query("SELECT id, name, prompt, state FROM bucket WHERE pipeline_id = ? ORDER BY position").all(id) as {
    id: number;
    name: string;
    prompt: string | null;
    state: string | null;
  }[]).map(b => ({ ...b, kind: b.state === null ? ("prompt" as const) : ("status" as const) }));
  return { ...pipeline, buckets } satisfies CopySource;
}

/**
 * Copies a Pipeline onto a Repo Binding in one go, and returns the copy's ID and its Buckets' IDs in order. Each Bucket
 * is copied with its settings and Allowlist, and each Status Bucket sets the State picked for it, which must be one of the
 * copy's project. On the original's own Repo Binding each keeps its review as it is; on another, each Prompt Bucket with a
 * Prompt awaits a proposal for the new repository. Nothing that's only the original's, such as its Work Items, Lined Up
 * Work Items or Runs, comes along.
 */
export async function copyPipeline(
  db: Database,
  states: StateSource,
  id: number,
  { name, repoBindingId, states: picked }: CopyInput,
): Promise<ChangeResult<{ id: number; bucketIds: number[] }>> {
  const source = copySource(db, id);
  if (!source) return refuse(404, PIPELINE_NOT_FOUND);
  const project = bindingProject(db, repoBindingId);
  if (!project) return refuse(404, REPO_BINDING_NOT_FOUND);
  const unmapped = checkCopyStates(source, picked);
  if (unmapped) return refuse(400, unmapped);
  // Only a Pipeline with Status Buckets needs the copy's States, so one without copies even while they can't be read.
  const resolved: CopyStates = {};
  if (Object.keys(picked).length) {
    const offered = projectStates(await states(project));
    for (const [bucketId, wanted] of Object.entries(picked)) {
      const matched = matchState(offered, project, wanted);
      if (!matched.ok) return matched;
      resolved[bucketId] = matched.state;
    }
  }
  return db.transaction((): ChangeResult<{ id: number; bucketIds: number[] }> => {
    const pipeline = copySource(db, id); // again, in case it changed while the Tracker answered
    if (!pipeline) return refuse(404, PIPELINE_NOT_FOUND);
    const changed = checkCopyStates(pipeline, resolved);
    if (changed) return refuse(409, `${changed} ${pipeline.name} changed while its copy was being made.`);
    const copy = createPipeline(db, { name, repoBindingId });
    if (!copy.ok) return copy;
    const elsewhere = repoBindingId !== pipeline.repoBindingId;
    const bucketIds = pipeline.buckets.map(bucket => {
      const copied = db
        .query(
          `INSERT INTO bucket (pipeline_id, position, name, prompt, state, review, proposal, review_error, model, effort, post_result)
           SELECT ?1, position, name, prompt, ?3, review, proposal, review_error, model, effort, post_result FROM bucket WHERE id = ?2
           RETURNING id`,
        )
        .get(copy.id, bucket.id, resolved[bucket.id] ?? null) as { id: number };
      db.query("INSERT INTO allowlist_entry (bucket_id, pattern) SELECT ?, pattern FROM allowlist_entry WHERE bucket_id = ? ORDER BY id").run(
        copied.id,
        bucket.id,
      );
      if (elsewhere && bucket.kind === "prompt" && bucket.prompt !== null) resetReview(db, copied.id, "proposing");
      return copied.id;
    });
    return { ok: true, id: copy.id, bucketIds };
  })();
}

export const PIPELINE_NOT_FOUND = "That Pipeline doesn't exist.";

/** A Prompt Bucket's options: the model and effort its Runs use (null for Claude Code's own), and whether to post results. */
export type PromptOptions = { model: string | null; effort: Effort | null; postResult: boolean };

/** A Prompt Bucket's name, Prompt and options, or a Status Bucket's name and Tracker State. */
export type BucketInput = ({ name: string; prompt: string | null } & PromptOptions) | { name: string; state: string };

/**
 * Checks the name is there and the Bucket either has a Prompt that uses only Prompt Tokens, or a state: a `state` makes a
 * Status Bucket, which has no options. A blank Prompt or model is none.
 */
export function parseBucket(input: unknown): BucketInput | { error: string } {
  const { name, prompt, state, model, effort, postResult } = (input ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim()) return { error: "Enter a name for the Bucket." };
  if (prompt !== undefined && prompt !== null && typeof prompt !== "string") return { error: "The Prompt must be text." };
  const text = prompt?.trim() || null;
  if (state !== undefined && state !== null) {
    if (typeof state !== "string" || !state.trim()) return { error: "Choose the state the Bucket sets." };
    if (text) return { error: "A Bucket either runs a Prompt or sets a state, not both." };
    if ([model, effort].some(o => o !== undefined && o !== null) || postResult === true) {
      return { error: "A Status Bucket runs no Prompt, so it has no model, effort or result to post." };
    }
    return { name: name.trim(), state: state.trim() };
  }
  const error = text && checkPrompt(text);
  if (error) return { error };
  const options = parseOptions(model, effort, postResult);
  return "error" in options ? options : { name: name.trim(), prompt: text, ...options };
}

function parseOptions(model: unknown, effort: unknown, postResult: unknown): PromptOptions | { error: string } {
  if (model !== undefined && model !== null && typeof model !== "string") return { error: "The model must be text." };
  const modelName = model?.trim() || null;
  if (effort !== undefined && effort !== null && !EFFORTS.includes(effort as Effort)) {
    return { error: `The effort must be ${EFFORTS.slice(0, -1).join(", ")} or ${EFFORTS.at(-1)}.` };
  }
  if (postResult !== undefined && typeof postResult !== "boolean") return { error: "Posting the result must be on or off." };
  return { model: modelName, effort: (effort as Effort | undefined) ?? null, postResult: postResult ?? false };
}

/**
 * Checks a Prompt Bucket's model is one this Instance's Claude Code offers, or the Bucket's `saved` one kept as it is
 * (which Claude Code may no longer offer), and its effort one that model supports. No model is Claude Code's default.
 * While the models can't be listed, a Bucket can only keep its model or use the default.
 */
async function checkModel(catalog: ModelCatalog, input: BucketInput, saved: string | null): Promise<ChangeResult> {
  if ("state" in input || (input.model === null && input.effort === null)) return { ok: true };
  const { model, effort } = input;
  const list = await catalog.list();
  const offered = list.ok ? list.models.find(m => m.value === model) : undefined;
  if (!offered) {
    if (model === null || model === saved) return { ok: true };
    return list.ok
      ? refuse(400, `This Instance's Claude Code doesn't offer ${model}.`)
      : refuse(502, `${list.error} Until it can, a Bucket can keep its model or use the default.`);
  }
  if (effort === null || offered.efforts.includes(effort)) return { ok: true };
  return refuse(400, offered.efforts.length ? `${offered.displayName} doesn't support ${effort} effort.` : `${offered.displayName} has no effort setting.`);
}

/** A Repo Binding's project in its Tracker. */
export type BindingProject = Omit<ProjectRef, "scope">;

/** Fetches the states of each Work Item type in a Repo Binding's project. */
export type StateSource = (project: BindingProject) => Promise<WorkItemTypeStates[]>;

/** Where a Bucket's choices come from: its project's states, and the models Claude Code offers. */
export type BucketSources = { states: StateSource; models: ModelCatalog };

/** The States a Status Bucket in the Pipeline can set. */
export const listPipelineStates = (db: Database, states: StateSource, pipelineId: number) =>
  listStates(states, projectOf(db, pipelineId), PIPELINE_NOT_FOUND);

/** The States a Status Bucket in a Pipeline on the Repo Binding can set, before any Pipeline exists for it. */
export const listBindingStates = (db: Database, states: StateSource, repoBindingId: number) =>
  listStates(states, bindingProject(db, repoBindingId), REPO_BINDING_NOT_FOUND);

/** The project's States, or a 404 refusal saying `notFound` when there's no project. */
async function listStates(states: StateSource, project: BindingProject | undefined, notFound: string): Promise<ChangeResult<{ states: ProjectState[] }>> {
  return project ? { ok: true, states: projectStates(await states(project)) } : refuse(404, notFound);
}

/** The project of a Repo Binding, or undefined when there's no such Repo Binding. */
const bindingProject = (db: Database, id: number) =>
  (db.query("SELECT tracker, project FROM repo_binding WHERE id = ?").get(id) as BindingProject | null) ?? undefined;

/** The input's state as the project's process spells it; refused when the project has no such state. */
async function resolveState(states: StateSource, project: BindingProject, input: BucketInput): Promise<ChangeResult<{ input: BucketInput }>> {
  if (!("state" in input)) return { ok: true, input };
  const matched = matchState(projectStates(await states(project)), project, input.state);
  return matched.ok ? { ok: true, input: { ...input, state: matched.state } } : matched;
}

/** The project's State named `wanted`, as its process spells it; refused when the project has no such State. */
function matchState(offered: ProjectState[], project: BindingProject, wanted: string): ChangeResult<{ state: string }> {
  const state = sameState(offered, wanted);
  if (state) return { ok: true, state };
  // A GitHub project is a repository, named `owner/repo`.
  return refuse(400, `${wanted} isn't a state in ${project.tracker === "github" ? project.project : `the ${project.project} project`}.`);
}

/**
 * Adds a Bucket at the end of the Pipeline, and returns its ID. A Status Bucket's state must be one of the project's. A
 * Prompt Bucket with a Prompt awaits a proposed Allowlist.
 */
export async function addBucket(
  db: Database,
  { states, models }: BucketSources,
  pipelineId: number,
  input: BucketInput,
): Promise<ChangeResult<{ id: number }>> {
  const project = projectOf(db, pipelineId);
  if (!project) return refuse(404, PIPELINE_NOT_FOUND);
  const modelCheck = await checkModel(models, input, null);
  if (!modelCheck.ok) return modelCheck;
  const resolved = await resolveState(states, project, input);
  if (!resolved.ok) return resolved;
  const { name, prompt, state, model, effort, postResult } = columns(resolved.input);
  return db.transaction((): ChangeResult<{ id: number }> => {
    if (!projectOf(db, pipelineId)) return refuse(404, PIPELINE_NOT_FOUND); // deleted meanwhile
    const row = db
      .query(
        `INSERT INTO bucket (pipeline_id, position, name, prompt, state, review, model, effort, post_result)
         VALUES (?1, (SELECT COALESCE(MAX(position) + 1, 0) FROM bucket WHERE pipeline_id = ?1), ?2, ?3, ?4, ?5, ?6, ?7, ?8) RETURNING id`,
      )
      .get(pipelineId, name, prompt, state, prompt === null ? null : "proposing", model, effort, postResult) as { id: number };
    if (state === null) for (const pattern of BASELINE) addToAllowlist(db, row.id, pattern);
    return { ok: true, ...row };
  })();
}

/**
 * Renames a Bucket and replaces its Prompt and options, or its state, which only an empty Status Bucket can change (its Work Items have
 * the old state in ADO). The Prompt can't change while uncommitted changes lock a Work Item in it, and a new Prompt awaits a
 * proposed Allowlist. A Bucket keeps its kind.
 */
export async function updateBucket(db: Database, { states, models }: BucketSources, id: number, input: BucketInput): Promise<ChangeResult> {
  const found = findBucket(db, id);
  if (!found.ok) return found;
  const modelCheck = await checkModel(models, input, found.bucket.kind === "prompt" ? found.bucket.model : null);
  if (!modelCheck.ok) return modelCheck;
  const resolved = await resolveState(states, found.pipeline, input);
  if (!resolved.ok) return resolved;
  const { name, prompt, state, model, effort, postResult } = columns(resolved.input);
  return db.transaction((): ChangeResult => {
    const found = findBucket(db, id); // again, in case it changed while the Tracker answered
    if (!found.ok) return found;
    const { bucket } = found;
    if (bucket.kind !== (state === null ? "prompt" : "status")) {
      const kind = bucket.kind === "prompt" ? "Prompt" : "Status";
      return refuse(409, `${bucket.name} is a ${kind} Bucket. A Bucket can't switch between Prompt and Status.`);
    }
    if (bucket.kind === "status" && state !== bucket.state && bucket.workItems.length) {
      return refuse(409, `${bucket.name} holds Work Items already set to ${bucket.state}. Only an empty Status Bucket can change its state.`);
    }
    const blocked = bucket.kind === "prompt" && prompt !== bucket.prompt && checkPromptChange(bucket);
    if (blocked) return refuse(409, blocked);
    db.query("UPDATE bucket SET name = ?, prompt = ?, state = ?, model = ?, effort = ?, post_result = ? WHERE id = ?")
      .run(name, prompt, state, model, effort, postResult, id);
    if (bucket.kind === "prompt" && prompt !== bucket.prompt) {
      resetReview(db, id, prompt === null ? null : "proposing");
    }
    return { ok: true };
  })();
}

const columns = (input: BucketInput) =>
  "state" in input
    ? { name: input.name, prompt: null, state: input.state, model: null, effort: null, postResult: 0 }
    : { ...input, state: null, postResult: input.postResult ? 1 : 0 };

export const workItemExists = (db: Database, id: number) => !!db.query("SELECT 1 FROM work_item WHERE id = ?").get(id);

export const workItemNotFound = (id: number) => `There's no Work Item #${id} on the board. Refresh the Backlog.`;

/** Why the Board's rules don't allow the Work Item to move into the Bucket, if they don't. */
export function checkPlacement(db: Database, workItemId: number, bucketId: number): ChangeResult {
  const row = db.query("SELECT * FROM work_item WHERE id = ?").get(workItemId) as WorkItemRow | null;
  if (!row) return refuse(404, workItemNotFound(workItemId));
  const blocked = checkMove(readBoard(db), row, bucketId);
  return blocked ? refuse(blocked === BUCKET_NOT_FOUND ? 404 : 409, blocked) : { ok: true };
}

/** A 404 refusal when there's no Work Item `id`, or null when there is. */
export const refuseMissingWorkItem = (db: Database, id: number): Refusal | null =>
  db.query("SELECT 1 FROM work_item WHERE id = ?").get(id) ? null : refuse(404, workItemNotFound(id));

/**
 * Moves a Work Item into a Bucket, if the Board's rules allow it. A move only changes where the Work Item is placed; it
 * takes the Work Item out of the Backlog, so it's no longer Lined Up.
 */
export function moveWorkItem(db: Database, workItemId: number, bucketId: number): ChangeResult {
  return db.transaction((): ChangeResult => {
    const allowed = checkPlacement(db, workItemId, bucketId);
    if (!allowed.ok) return allowed;
    db.query(
      "INSERT INTO placement (work_item_id, bucket_id) VALUES (?1, ?2) ON CONFLICT (work_item_id) DO UPDATE SET bucket_id = ?2",
    ).run(workItemId, bucketId);
    db.query("DELETE FROM lined_up WHERE work_item_id = ?").run(workItemId);
    endStaleArrivals(db);
    return { ok: true };
  })();
}

/** Deletes a Pipeline and its Buckets, if it holds no Work Items. */
export function deletePipeline(db: Database, id: number): ChangeResult {
  return db.transaction((): ChangeResult => {
    const pipeline = readBoard(db).find(p => p.id === id);
    if (!pipeline) return refuse(404, PIPELINE_NOT_FOUND);
    const blocked = checkPipelineDeletion(pipeline);
    if (blocked) return refuse(409, blocked);
    db.query("DELETE FROM pipeline WHERE id = ?").run(id);
    endStaleArrivals(db);
    return { ok: true };
  })();
}

/** Moves an empty Bucket to `position` (0 is first) in its Pipeline. */
export function reorderBucket(db: Database, id: number, position: number): ChangeResult {
  return db.transaction((): ChangeResult => {
    const found = findBucket(db, id);
    if (!found.ok) return found;
    const { pipeline, bucket } = found;
    if (position >= pipeline.buckets.length) return refuse(400, `${pipeline.name} has only ${pipeline.buckets.length} Buckets.`);
    const blocked = checkBucketEmpty(bucket);
    if (blocked) return refuse(409, blocked);
    const order = pipeline.buckets.filter(b => b !== bucket);
    order.splice(position, 0, bucket);
    const update = db.query("UPDATE bucket SET position = ? WHERE id = ?");
    order.forEach((b, i) => update.run(i, b.id));
    return { ok: true };
  })();
}

/** Deletes an empty Bucket. */
export function deleteBucket(db: Database, id: number): ChangeResult {
  return db.transaction((): ChangeResult => {
    const found = findBucket(db, id);
    if (!found.ok) return found;
    const blocked = checkBucketEmpty(found.bucket);
    if (blocked) return refuse(409, blocked);
    db.query("DELETE FROM bucket WHERE id = ?").run(id);
    return { ok: true };
  })();
}

/** The project of the Pipeline's Repo Binding, or undefined when there's no such Pipeline. */
function projectOf(db: Database, id: number): BindingProject | undefined {
  const row = db.query("SELECT r.tracker, r.project FROM pipeline p JOIN repo_binding r ON r.id = p.repo_binding_id WHERE p.id = ?").get(id);
  return (row as BindingProject | null) ?? undefined;
}

function findBucket(db: Database, id: number) {
  for (const pipeline of readBoard(db)) {
    const bucket = pipeline.buckets.find(b => b.id === id);
    if (bucket) return { ok: true as const, pipeline, bucket };
  }
  return refuse(404, BUCKET_NOT_FOUND);
}
