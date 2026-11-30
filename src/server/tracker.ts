// A Tracker is where Work Items live. Each one has a gateway, the only module that talks to it; tests swap them for
// in-memory fakes. Everything else names Work Items, projects and scopes with the Tracker-neutral references below.

export const TRACKERS = ["ado", "github"] as const;
export type Tracker = (typeof TRACKERS)[number];

/** The States the board shows a GitHub Work Item in: open, or closed for either reason. */
export const GITHUB_OPEN = "Open";
export const GITHUB_CLOSED = "Closed";

/**
 * One Work Item in its Tracker: its number is unique within its scope. In ADO, the scope is the organization and the
 * number the Work Item's id; in GitHub, the scope and the project are both the repository (`owner/repo`) and the number
 * the issue's. A cached Work Item is its own reference.
 */
export type WorkItemRef = { tracker: Tracker; scope: string; project: string; number: number };

/** One project in its Tracker: in ADO, an organization's project; in GitHub, a repository. */
export type ProjectRef = Omit<WorkItemRef, "number">;

/** The Work Items one Tracker's listing covers: in ADO, projects of one organization; in GitHub, one repository. */
export type TrackerScope = { tracker: Tracker; scope: string; projects: string[] };

/** A Work Item as the board caches and shows it. */
export type WorkItem = {
  /** The board's own identity for it, which every table referring to a Work Item uses. */
  id: number;
  tracker: Tracker;
  /** Its number in its Tracker, unique within its scope (in ADO, its organization; in GitHub, its repository). */
  number: number;
  title: string;
  type: string;
  state: string;
  tags: string[];
  project: string;
  /** Last segment of the iteration path, or null when the item isn't in a sprint. */
  sprint: string | null;
  url: string;
  /** Its open Predecessors, by number; the Work Item is Blocked while there are any. */
  predecessors: Predecessor[];
};

/**
 * A Work Item as its Tracker lists it: everything the board caches but its local id, and when it was created there (an ISO
 * timestamp), which the Creation Cutoff reads.
 */
export type ListedWorkItem = Omit<WorkItem, "id"> & { createdAt: string };

/**
 * An item linked to a Work Item as its Predecessor that isn't yet done (in ADO, in a Resolved, Completed or Removed
 * State, or one of the Unblocking States for its type), from any project, with any assignee and of any type.
 */
export type Predecessor = {
  /** Its number in the Tracker. */
  id: number;
  /** Null when the user can't read it; it then counts as open. */
  title: string | null;
  url: string;
};

export type TrackerRepo = {
  id: string;
  name: string;
  /** The HTTPS clone URL. */
  remoteUrl: string;
  /** The SSH clone URL. */
  sshUrl: string;
};

/**
 * The Unblocking States: by Work Item type, the names of States that count as done for a Predecessor of that type even though
 * its process counts them as still in progress. ADO only.
 */
export type UnblockingStates = Record<string, string[]>;

/** Whether a Predecessor of this type in this State counts as done by being one of the Unblocking States. */
export const isUnblockingState = (unblockingStates: UnblockingStates, type: string, state: string) =>
  unblockingStates[type]?.includes(state) ?? false;

/**
 * The states one Work Item type can be in, as its project's process defines them, and those among them that count as done
 * for a Predecessor whatever the Unblocking States (in ADO, the Resolved, Completed and Removed categories).
 */
export type WorkItemTypeStates = { type: string; states: string[]; doneByProcess: string[] };

/** An item directly under a Work Item. */
export type Child = {
  /** Its number in the Tracker. */
  id: number;
  title: string;
  type: string;
  state: string;
  /** Whether its State counts as closed. */
  closed: boolean;
  url: string;
  /** Its position in the Tracker's backlog order (lower comes first), or null when it has none. */
  order: number | null;
};

/** A State a Work Item type allows in a project. */
export type AllowedState = { name: string; closed: boolean };

export interface TrackerGateway {
  /**
   * Work Items assigned to the signed-in user that aren't closed, from the scope, with their open Predecessors: a
   * Predecessor in one of the Unblocking States for its type doesn't count as open (none when they're left out).
   */
  listMyActiveWorkItems(scope: TrackerScope, unblockingStates?: UnblockingStates): Promise<ListedWorkItem[]>;
  /** The enabled git repositories of one project. */
  listRepos(project: ProjectRef): Promise<TrackerRepo[]>;
  /** The Work Item's direct Children, in no particular order. */
  listChildren(workItem: WorkItemRef): Promise<Child[]>;
  /** The States a Work Item type allows in a project, in the process's order. */
  listStates(project: ProjectRef, type: string): Promise<AllowedState[]>;
  /** Sets the Work Item's State; throws TrackerError with the Tracker's reason when it refuses. */
  setState(workItem: WorkItemRef, state: string): Promise<void>;
  /** Adds a comment, written in Markdown, to the Work Item; throws TrackerError with the Tracker's reason when it refuses. */
  addComment(workItem: WorkItemRef, markdown: string): Promise<void>;
  /** The states of each of the board's Work Item types in one project. */
  listWorkItemStates(project: ProjectRef): Promise<WorkItemTypeStates[]>;
  /** Makes the lightest call the Tracker answers, to test the Tracker Connection; throws TrackerError when it fails. */
  checkConnection(scope: string): Promise<void>;
  /** The credential that signed the latest call to the Tracker, or null before any call has been signed. */
  signedInWith(): CredentialSource | null;
}

/** One gateway per Tracker. */
export type TrackerGateways = Record<Tracker, TrackerGateway>;

/**
 * How the board signs in to a Tracker: the `az` CLI's sign-in (ADO) or the `gh` CLI's (GitHub), or the Tracker's PAT kept in
 * the OS secret store or the Instance's environment.
 */
export type CredentialSource = "az" | "gh" | "pat";

/**
 * Why a call to a Tracker failed, when it's down to the connection: there's no credential at all, the Tracker rejected it
 * (or denied access), or it couldn't be reached. Without one, the Tracker answered and refused the request itself.
 */
export type TrackerFailure = "signed-out" | "rejected" | "unreachable";

/** Thrown for any failure talking to a Tracker; the message is safe to show the user. */
export class TrackerError extends Error {
  constructor(
    message: string,
    readonly kind?: TrackerFailure,
  ) {
    super(message);
  }
}

/** How the user names a Tracker. */
export const TRACKER_NAMES: Record<Tracker, string> = { ado: "Azure DevOps", github: "GitHub" };
