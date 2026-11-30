import type { Settings } from "./settings.ts";
import type { TrackerGateways } from "./tracker.ts";

/** A State offered as an Unblocking State; one already done counts whether chosen or not. */
export type UnblockingStateOption = { name: string; done: boolean };

/** One Work Item type's States, offered as Unblocking States. */
export type UnblockingTypeOptions = { type: string; states: UnblockingStateOption[] };

/**
 * Each ADO Work Item type's States across the configured projects, in process order with each project's new ones after
 * the last. A name counts as one State in every project, so it's done only when every project that has it says so; none
 * without an organization.
 */
export async function listUnblockingStateOptions(trackers: TrackerGateways, { organization, projects }: Settings): Promise<UnblockingTypeOptions[]> {
  if (!organization) return [];
  const perProject = await Promise.all(projects.map(project => trackers.ado.listWorkItemStates({ tracker: "ado", scope: organization, project })));
  const types = new Map<string, Map<string, boolean>>();
  for (const { type, states, doneByProcess } of perProject.flat()) {
    const offered = types.get(type) ?? new Map<string, boolean>();
    for (const name of states) offered.set(name, (offered.get(name) ?? true) && doneByProcess.includes(name));
    types.set(type, offered);
  }
  return [...types].map(([type, offered]) => ({ type, states: [...offered].map(([name, done]) => ({ name, done })) }));
}
