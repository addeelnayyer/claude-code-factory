// The Copy dialog's logic: what it starts with, the States it pre-fills, and whether the user can confirm the Copy.
import { checkCopyStates, checkPipelineName, sameState, unpickedStates, type CopySource, type CopyStates, type ProjectState } from "../server/board.ts";
import type { CopyInput } from "../server/pipelines.ts";
import type { Pipeline } from "./api.ts";

/** What the user is about to make: the copy's name, the Repo Binding it's for, and the State picked for each Status Bucket. */
export type CopyForm = CopyInput;

/** The original Pipeline, with the State each of its Status Buckets sets. */
export type CopyOriginal = CopySource & { buckets: ({ kind: "prompt" } | { kind: "status"; state: string })[] };

/** The copy's project States: null while they load, or why they can't be read. */
export type TargetStates = { states: ProjectState[] } | { error: string } | null;

/** The dialog for copying `pipeline` starts with the name "<original> (copy)", onto the original's own Repo Binding. */
export const startCopy = (pipeline: Pick<Pipeline, "name" | "repoBindingId">): CopyForm => ({
  name: `${pipeline.name} (copy)`,
  repoBindingId: pipeline.repoBindingId,
  states: {},
});

/** Each Status Bucket's State in the copy's project with the same name as its own, for those that have one. */
export function prefillStates(pipeline: CopyOriginal, offered: ProjectState[]): CopyStates {
  const states: CopyStates = {};
  for (const bucket of pipeline.buckets) {
    const state = bucket.kind === "status" && sameState(offered, bucket.state);
    if (state) states[bucket.id] = state;
  }
  return states;
}

export { unpickedStates };

/** Why the Copy of `pipeline` can't be confirmed yet, or null when it can: the server checks the same rules. */
export function copyBlocked(pipeline: CopySource, form: CopyForm, target: TargetStates): string | null {
  const blank = checkPipelineName(form.name);
  if (blank || !pipeline.buckets.some(b => b.kind === "status")) return blank;
  if (target === null) return "Loading the States of the copy's project…";
  if ("error" in target) return `The copy's States can't be read, so its Status Buckets can't be set: ${target.error}`;
  return checkCopyStates(pipeline, form.states);
}
