import { GITHUB_STATES, GITHUB_WORK_ITEM_STATES, type IssueState } from "../../src/server/github/http-gateway.ts";
import {
  GITHUB_CLOSED,
  GITHUB_OPEN,
  TrackerError,
  type AllowedState,
  type Child,
  type CredentialSource,
  type ListedWorkItem,
  type ProjectRef,
  type TrackerFailure,
  type TrackerGateway,
  type TrackerRepo,
  type TrackerScope,
  type WorkItemRef,
  type WorkItemTypeStates,
} from "../../src/server/tracker.ts";

/** An issue (or, with `pullRequest`, a pull request) as GitHub holds it, in its repository `owner/repo`. */
export type FakeIssue = {
  repo: string;
  number: number;
  title: string;
  state?: IssueState["state"];
  /** Logins; the signed-in user unless given. */
  assignees?: string[];
  labels?: string[];
  milestone?: string | null;
  /** Its issue type's name, or null when it has none. */
  issueType?: string | null;
  pullRequest?: boolean;
  /** Why it was closed (completed unless given); null or "reopened" while it's open. */
  stateReason?: IssueState["reason"] | "reopened";
  /** When it was created, as an ISO timestamp; just now unless given. */
  createdAt?: string;
  /** The issue it's a sub-issue of, in any repository. */
  parent?: IssueKey;
  /** The issues it's blocked by, in any repository. */
  blockedBy?: IssueKey[];
};

/** Names one issue: its repository `owner/repo` and number. */
export type IssueKey = { repo: string; number: number };

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const sameIssue = (a: IssueKey, b: IssueKey) => sameRepo(a.repo, b.repo) && a.number === b.number;
const issueUrl = (i: FakeIssue) => `https://github.com/${i.repo}/${i.pullRequest ? "pull" : "issues"}/${i.number}`;

/** In-memory GitHub: holds issues and pull requests, answers listings the way GitHub would, and records every call. */
export class FakeGitHubGateway implements TrackerGateway {
  readonly me = "octocat";
  readonly calls: { method: string; args: unknown[] }[] = [];
  /** The credential that signs each call. */
  source: CredentialSource = "gh";
  /** Every change GitHub made to an issue's state, oldest first. */
  readonly stateWrites: { repo: string; number: number; state: IssueState["state"]; reason: IssueState["reason"] }[] = [];
  private issues: FakeIssue[] = [];
  private failure: TrackerError | null = null;
  private stateWriteFailure: string | null = null;
  private commentFailure: string | null = null;
  /** Every comment GitHub accepted on an issue, in order. */
  readonly comments: { repo: string; number: number; markdown: string }[] = [];
  /** Repositories where sub-issues aren't available, or issue dependencies aren't. */
  private withoutSubIssues = new Set<string>();
  private withoutDependencies = new Set<string>();

  add(...issues: FakeIssue[]) {
    this.issues.push(...issues);
  }

  update(repo: string, number: number, patch: Partial<FakeIssue>) {
    Object.assign(this.issue(repo, number), patch);
  }

  /** An issue as GitHub holds it now. */
  issue(repo: string, number: number): FakeIssue {
    const issue = this.issues.find(i => i.repo.toLowerCase() === repo.toLowerCase() && i.number === number);
    if (!issue) throw new Error(`no fake issue ${repo}#${number}`);
    return issue;
  }

  /** Makes GitHub refuse every change to an issue's state with `message`, or accept them again with null. */
  failStateWriteWith(message: string | null) {
    this.stateWriteFailure = message;
  }

  /** Makes GitHub refuse every new comment with `message`, or accept them again with null. */
  failCommentWith(message: string | null) {
    this.commentFailure = message;
  }

  /** Makes sub-issues unavailable in the repository, as GitHub does where they aren't enabled. */
  disableSubIssues(repo: string) {
    this.withoutSubIssues.add(repo.toLowerCase());
  }

  /** Makes issue dependencies ("blocked by") unavailable in the repository. */
  disableDependencies(repo: string) {
    this.withoutDependencies.add(repo.toLowerCase());
  }

  /**
   * Makes every call fail with `message`, or stops failing with null; `kind` says when it's down to the connection rather
   * than GitHub refusing the request.
   */
  failWith(message: string | null, kind?: TrackerFailure) {
    this.failure = message === null ? null : new TrackerError(message, kind);
  }

  async listMyActiveWorkItems(scope: TrackerScope): Promise<ListedWorkItem[]> {
    this.calls.push({ method: "listMyActiveWorkItems", args: [scope] });
    if (this.failure) throw this.failure;
    const repo = scope.scope.toLowerCase();
    return this.issues
      .filter(i => i.repo.toLowerCase() === repo && (i.state ?? "open") === "open" && !i.pullRequest)
      .filter(i => (i.assignees ?? [this.me]).includes(this.me))
      .map(i => ({
        tracker: "github" as const,
        number: i.number,
        title: i.title,
        type: i.issueType ?? "Issue",
        state: GITHUB_OPEN,
        tags: i.labels ?? [],
        project: scope.scope,
        sprint: i.milestone ?? null,
        url: issueUrl(i),
        predecessors: this.openPredecessors(i),
        createdAt: i.createdAt ?? new Date().toISOString(),
      }));
  }

  /** The open issues `issue` is blocked by, from any repository; none where its repository has no dependencies. */
  private openPredecessors(issue: FakeIssue) {
    if (this.withoutDependencies.has(issue.repo.toLowerCase())) return [];
    return this.issues
      .filter(p => (p.state ?? "open") === "open" && (issue.blockedBy ?? []).some(k => sameIssue(k, p)))
      .map(p => ({ id: p.number, title: p.title, url: issueUrl(p) }));
  }

  async listRepos(project: ProjectRef): Promise<TrackerRepo[]> {
    this.calls.push({ method: "listRepos", args: [project] });
    if (this.failure) throw this.failure;
    return [];
  }

  async listChildren(workItem: WorkItemRef): Promise<Child[]> {
    this.calls.push({ method: "listChildren", args: [workItem] });
    if (this.failure) throw this.failure;
    if (this.withoutSubIssues.has(workItem.scope.toLowerCase())) return [];
    const key = { repo: workItem.scope, number: workItem.number };
    return this.issues
      .filter(i => i.parent && sameIssue(i.parent, key))
      .map((i, order) => ({
        id: i.number,
        title: i.title,
        type: i.issueType ?? "Issue",
        state: (i.state ?? "open") === "open" ? GITHUB_OPEN : GITHUB_CLOSED,
        closed: i.state === "closed",
        url: issueUrl(i),
        order,
      }));
  }

  async listStates(project: ProjectRef, type: string): Promise<AllowedState[]> {
    this.calls.push({ method: "listStates", args: [project, type] });
    if (this.failure) throw this.failure;
    return GITHUB_STATES.map(({ name, closed }) => ({ name, closed }));
  }

  async listWorkItemStates(project: ProjectRef): Promise<WorkItemTypeStates[]> {
    this.calls.push({ method: "listWorkItemStates", args: [project] });
    if (this.failure) throw this.failure;
    return GITHUB_WORK_ITEM_STATES;
  }

  async setState(workItem: WorkItemRef, state: string): Promise<void> {
    this.calls.push({ method: "setState", args: [workItem, state] });
    if (this.failure) throw this.failure;
    const target = GITHUB_STATES.find(s => s.name === state);
    if (!target) throw new TrackerError(`Validation Failed: "${state}" isn't an issue state.`);
    const issue = this.issue(workItem.scope, workItem.number);
    // Like the real gateway, it writes nothing when the issue is already in that State, so GitHub has nothing to refuse.
    if ((issue.state ?? "open") === target.state && (target.state === "open" || (issue.stateReason ?? "completed") === target.reason)) return;
    if (this.stateWriteFailure) throw new TrackerError(this.stateWriteFailure);
    issue.state = target.state;
    issue.stateReason = target.reason ?? "reopened";
    this.stateWrites.push({ repo: issue.repo, number: issue.number, state: target.state, reason: target.reason });
  }

  async addComment(workItem: WorkItemRef, markdown: string): Promise<void> {
    this.calls.push({ method: "addComment", args: [workItem, markdown] });
    if (this.failure) throw this.failure;
    const issue = this.issue(workItem.scope, workItem.number);
    // Like the real gateway, it never comments on a pull request.
    if (issue.pullRequest) throw new TrackerError(`${workItem.scope}#${workItem.number} is a pull request, not an issue.`);
    if (this.commentFailure) throw new TrackerError(this.commentFailure);
    this.comments.push({ repo: issue.repo, number: issue.number, markdown });
  }

  async checkConnection(scope: string): Promise<void> {
    this.calls.push({ method: "checkConnection", args: [scope] });
    if (this.failure) throw this.failure;
  }

  signedInWith(): CredentialSource | null {
    return this.source;
  }
}
