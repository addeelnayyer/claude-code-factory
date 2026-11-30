import { workItemUrl } from "../../src/server/ado/http-gateway.ts";
import {
  isUnblockingState,
  TrackerError,
  type AllowedState,
  type Child,
  type ListedWorkItem,
  type TrackerFailure,
  type CredentialSource,
  type Predecessor,
  type ProjectRef,
  type TrackerGateway,
  type TrackerRepo,
  type TrackerScope,
  type UnblockingStates,
  type WorkItemRef,
  type WorkItemTypeStates,
} from "../../src/server/tracker.ts";

/** A Work Item as ADO holds it, by its ADO id. */
export type FakeWorkItem = {
  id: number;
  title: string;
  type: string;
  state: string;
  project: string;
  organization?: string;
  assignedTo?: string;
  tags?: string[];
  sprint?: string | null;
  /** Its area path; its project's root area unless given. */
  area?: string;
  /** The id of the item it's a Child of. */
  parent?: number;
  /** Its position in ADO's backlog order. */
  order?: number;
  /** The ids of the items linked to it as its Predecessors. */
  predecessors?: number[];
  /** Its Description, as ADO holds it (HTML). */
  description?: string;
  /** When it was created, as an ISO timestamp; just now unless given. */
  createdAt?: string;
};

/** A State a type allows; `resolved` puts it in the Resolved category, which ends a Predecessor but doesn't close. */
export type FakeState = AllowedState & { resolved?: boolean };

// The states in the "Completed" and "Removed" categories of the processes the tests use.
const CLOSED = ["Closed", "Done", "Removed"];
// The states in the "Resolved" category of the processes the tests use.
const RESOLVED = ["Resolved"];

// The Agile process's states for the board's Work Item types, which every project uses unless a test says otherwise.
const AGILE: Omit<WorkItemTypeStates, "doneByProcess">[] = [
  { type: "User Story", states: ["New", "Active", "Resolved", "Closed", "Removed"] },
  { type: "Feature", states: ["New", "Active", "Resolved", "Closed", "Removed"] },
  { type: "Bug", states: ["New", "Active", "Resolved", "Closed"] },
  { type: "Task", states: ["New", "Active", "Closed", "Removed"] },
];

/** In-memory ADO: holds Work Items, answers queries the way ADO would, and records every call. */
export class FakeAdoGateway implements TrackerGateway {
  readonly me = "me@example.com";
  readonly calls: { method: string; args: unknown[] }[] = [];
  /** The teams the user belongs to, by name. */
  readonly teams = ["Web Team"];
  private items: FakeWorkItem[] = [];
  private repos: (TrackerRepo & { organization: string; project: string })[] = [];
  private failure: TrackerError | null = null;
  /** The credential that signs each call. */
  source: CredentialSource = "az";
  private held: Promise<void> | null = null;
  private states = new Map<string, FakeState[]>();
  private stateWriteFailure: string | null = null;
  /** Every State write ADO accepted, in order. */
  readonly stateWrites: { id: number; state: string }[] = [];
  private forbidden: { from: string; to: string }[] = [];
  private commentFailure: string | null = null;
  /** Every comment ADO accepted, in order. */
  readonly comments: { organization: string; project: string; workItemId: number; markdown: string }[] = [];

  add(...items: FakeWorkItem[]) {
    this.items.push(...items);
  }

  update(id: number, patch: Partial<FakeWorkItem>) {
    const item = this.items.find(i => i.id === id);
    if (!item) throw new Error(`no fake work item ${id}`);
    Object.assign(item, patch);
  }

  /** Adds a git repository to a project, with the clone URLs ADO would report for it. */
  addRepo(project: string, name: string, organization = "contoso") {
    const path = `${encodeURIComponent(organization)}/${encodeURIComponent(project)}`;
    this.repos.push({
      organization,
      project,
      id: crypto.randomUUID(),
      name,
      remoteUrl: `https://${organization}@dev.azure.com/${path}/_git/${encodeURIComponent(name)}`,
      sshUrl: `git@ssh.dev.azure.com:v3/${path}/${encodeURIComponent(name)}`,
    });
  }

  /** Sets the States a type allows in a project. */
  setStates(project: string, type: string, states: FakeState[], organization = "contoso") {
    this.states.set(`${organization}/${project}/${type}`, states);
  }

  /** Makes ADO reject changing a Work Item's state from `from` to `to`, as a process rule would. */
  forbidTransition(from: string, to: string) {
    this.forbidden.push({ from, to });
  }

  /** A Work Item as ADO holds it now. */
  item(id: number): FakeWorkItem {
    const item = this.items.find(i => i.id === id);
    if (!item) throw new Error(`no fake work item ${id}`);
    return item;
  }

  /**
   * Makes every call fail with `message`, or stops failing with null; `kind` says when it's down to the connection
   * rather than ADO refusing the request.
   */
  failWith(message: string | null, kind?: TrackerFailure) {
    this.failure = message === null ? null : new TrackerError(message, kind);
  }

  /** Holds every listing of Work Items or pull requests until the returned function is called, as a slow ADO would. */
  holdListings(): () => void {
    let release!: () => void;
    this.held = new Promise(resolve => (release = resolve));
    return release;
  }

  /** Makes State writes fail with `message` (e.g. a rule ADO enforces), or stops failing with null. */
  failStateWriteWith(message: string | null) {
    this.stateWriteFailure = message;
  }

  /** Makes adding a comment fail with `message`, or stops failing with null. */
  failCommentWith(message: string | null) {
    this.commentFailure = message;
  }

  async listMyActiveWorkItems(scope: TrackerScope, unblockingStates: UnblockingStates = {}): Promise<ListedWorkItem[]> {
    this.calls.push({ method: "listMyActiveWorkItems", args: [scope] });
    await this.held;
    if (this.failure) throw this.failure;
    return this.items
      .filter(i => (i.organization ?? "contoso") === scope.scope)
      .filter(i => scope.projects.includes(i.project))
      .filter(i => (i.assignedTo ?? this.me) === this.me)
      .filter(i => !this.isClosed(i))
      .map(({ id, organization, assignedTo, parent, order, predecessors, createdAt, area, ...i }) => ({
        ...i,
        tracker: "ado" as const,
        number: id,
        tags: i.tags ?? [],
        sprint: i.sprint ?? null,
        url: workItemUrl(organization ?? "contoso", i.project, id),
        predecessors: this.openPredecessors(organization ?? "contoso", predecessors ?? [], unblockingStates),
        createdAt: createdAt ?? new Date().toISOString(),
      }));
  }

  async listRepos(where: ProjectRef): Promise<TrackerRepo[]> {
    this.calls.push({ method: "listRepos", args: [where] });
    const { scope: organization, project } = where;
    if (this.failure) throw this.failure;
    return this.repos
      .filter(r => r.organization === organization && r.project === project)
      .map(({ organization, project, ...r }) => r);
  }

  async listWorkItemStates(where: ProjectRef): Promise<WorkItemTypeStates[]> {
    this.calls.push({ method: "listWorkItemStates", args: [where] });
    const { scope: organization, project } = where;
    if (this.failure) throw this.failure;
    return AGILE.map(({ type }) => {
      const states = this.allowed(organization, project, type);
      return { type, states: states.map(s => s.name), doneByProcess: states.filter(s => s.closed || s.resolved).map(s => s.name) };
    }).filter(t => t.states.length);
  }

  async listChildren(workItem: WorkItemRef): Promise<Child[]> {
    this.calls.push({ method: "listChildren", args: [workItem] });
    const { scope: organization, number: workItemId } = workItem;
    if (this.failure) throw this.failure;
    return this.items
      .filter(i => (i.organization ?? "contoso") === organization && i.parent === workItemId)
      .map(i => ({
        id: i.id,
        title: i.title,
        type: i.type,
        state: i.state,
        closed: this.isClosed(i),
        url: workItemUrl(organization, i.project, i.id),
        order: i.order ?? null,
      }));
  }

  async listStates(where: ProjectRef, type: string): Promise<AllowedState[]> {
    this.calls.push({ method: "listStates", args: [where, type] });
    const { scope: organization, project } = where;
    if (this.failure) throw this.failure;
    return this.allowed(organization, project, type).map(({ name, closed }) => ({ name, closed }));
  }

  /** Every state write asked for so far, oldest first, as [organization, id, state]. */
  stateChanges() {
    return this.calls
      .filter(c => c.method === "setState")
      .map(c => {
        const [{ scope, number }, state] = c.args as [WorkItemRef, string];
        return [scope, number, state];
      });
  }

  async setState(workItem: WorkItemRef, state: string): Promise<void> {
    this.calls.push({ method: "setState", args: [workItem, state] });
    const { scope: organization, number: workItemId } = workItem;
    if (this.failure) throw this.failure;
    if (this.stateWriteFailure) throw new TrackerError(this.stateWriteFailure);
    const item = this.items.find(i => i.id === workItemId && (i.organization ?? "contoso") === organization);
    if (!item) throw new TrackerError(`Work item ${workItemId} does not exist.`);
    if (!this.allowed(organization, item.project, item.type).some(s => s.name === state)) {
      throw new TrackerError(`TF401320: Rule Error for field State. Error code: LimitedToValues. '${state}' isn't an allowed value.`);
    }
    if (this.forbidden.some(f => f.from === item.state && f.to === state)) {
      throw new TrackerError(`TF401320: Rule Error for field State. Error code: InvalidTransition. ${item.state} can't change to ${state}.`);
    }
    item.state = state;
    this.stateWrites.push({ id: workItemId, state });
  }

  async addComment(workItem: WorkItemRef, markdown: string): Promise<void> {
    this.calls.push({ method: "addComment", args: [workItem, markdown] });
    const { scope: organization, project, number: workItemId } = workItem;
    if (this.failure) throw this.failure;
    if (this.commentFailure) throw new TrackerError(this.commentFailure);
    this.comments.push({ organization, project, workItemId, markdown });
  }

  async checkConnection(organization: string): Promise<void> {
    this.calls.push({ method: "checkConnection", args: [organization] });
    if (this.failure) throw this.failure;
  }

  signedInWith(): CredentialSource | null {
    return this.source;
  }

  /**
   * The linked items, from any project, assignee or type, that aren't in a Resolved, Completed or Removed State. An id the
   * fake doesn't hold stands for one the user can't read, which counts as open without a title.
   */
  private openPredecessors(organization: string, ids: number[], unblockingStates: UnblockingStates): Predecessor[] {
    const found = this.items.filter(i => (i.organization ?? "contoso") === organization && ids.includes(i.id));
    return [
      ...found
        .filter(i => !this.isClosed(i) && !this.isResolved(i) && !isUnblockingState(unblockingStates, i.type, i.state))
        .map(i => ({ id: i.id, title: i.title, url: workItemUrl(organization, i.project, i.id) })),
      ...ids.filter(id => !found.some(i => i.id === id)).map(id => ({ id, title: null, url: workItemUrl(organization, null, id) })),
    ].sort((a, b) => a.id - b.id);
  }

  /** In the Resolved category by its type's allowed States when they're set, otherwise by the processes' usual names. */
  private isResolved(i: FakeWorkItem): boolean {
    return this.allowed(i.organization ?? "contoso", i.project, i.type).find(s => s.name === i.state)?.resolved ?? RESOLVED.includes(i.state);
  }

  /** Closed by its type's allowed States when they're set, otherwise by the processes' usual closed names. */
  private isClosed(i: FakeWorkItem): boolean {
    return this.allowed(i.organization ?? "contoso", i.project, i.type).find(s => s.name === i.state)?.closed ?? CLOSED.includes(i.state);
  }

  /** The States set for the type, or else its Agile process States. */
  private allowed(organization: string, project: string, type: string): FakeState[] {
    const set = this.states.get(`${organization}/${project}/${type}`);
    return set ?? (AGILE.find(t => t.type === type)?.states ?? []).map(name => ({ name, closed: CLOSED.includes(name), resolved: RESOLVED.includes(name) }));
  }
}
