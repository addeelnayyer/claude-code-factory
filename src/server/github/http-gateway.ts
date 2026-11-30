import type { CredentialProvider } from "../credentials.ts";
import {
  GITHUB_CLOSED,
  GITHUB_OPEN,
  TrackerError,
  type AllowedState,
  type Child,
  type CredentialSource,
  type ListedWorkItem,
  type Predecessor,
  type TrackerGateway,
  type TrackerRepo,
  type TrackerScope,
  type WorkItemRef,
  type WorkItemTypeStates,
} from "../tracker.ts";
import { createGitHubCredentialProvider } from "./credentials.ts";

/** An issue's state and, once closed, why, as GitHub's REST API names them. */
export type IssueState = { state: "open" | "closed"; reason: "completed" | "not_planned" | null };

/** GitHub's fixed States, which every issue type allows, each with the issue state it stands for. */
export const GITHUB_STATES: (AllowedState & IssueState)[] = [
  { name: GITHUB_OPEN, closed: false, state: "open", reason: null },
  { name: "Closed as completed", closed: true, state: "closed", reason: "completed" },
  { name: "Closed as not planned", closed: true, state: "closed", reason: "not_planned" },
];

/** The States of every GitHub Work Item type: each allows all three, so one entry stands for them all. */
export const GITHUB_WORK_ITEM_STATES: WorkItemTypeStates[] = [
  { type: "Issue", states: GITHUB_STATES.map(s => s.name), doneByProcess: GITHUB_STATES.filter(s => s.closed).map(s => s.name) },
];

/** How to make one call: GET unless told otherwise, with any body sent as JSON. */
type CallOptions = { method?: string; body?: object };

/**
 * The gateway's methods that call GitHub; the rest answer without it until later GitHub work, so they say nothing about the
 * Tracker Connection.
 */
export const GITHUB_CALLS = ["listMyActiveWorkItems", "listChildren", "setState", "checkConnection"] as const satisfies readonly (keyof TrackerGateway)[];

const API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const PAGE_SIZE = 100; // the most GitHub returns per page
/** How many requests a listing makes at once, to stay clear of GitHub's secondary rate limits. */
const CONCURRENT_REQUESTS = 4;

type Issue = {
  number: number;
  title: string;
  html_url: string;
  labels: (string | { name?: string })[];
  milestone: { title: string } | null;
  created_at: string;
  /** Its issue type; missing where the repository's owner has no issue types. */
  type?: { name: string } | null;
  /** Set only on pull requests, which the issues API lists too. */
  pull_request?: unknown;
  /** How many open issues block it; missing where the repository has no issue dependencies. */
  issue_dependencies_summary?: { blocked_by: number };
};

/** An issue linked to another, as its sub-issue or one it is blocked by, from any repository. */
type LinkedIssue = {
  number: number;
  title: string;
  html_url: string;
  state: "open" | "closed";
  type?: { name: string } | null;
};

const enc = encodeURIComponent;
/** A path such as a repository's `owner/repo`, each part encoded. */
const repoPath = (repo: string) => repo.split("/").map(enc).join("/");

/**
 * The real GitHub gateway, over github.com's REST API; `send` makes the HTTP requests (swapped only in tests). For now
 * it lists Work Items with their Predecessors, reads Children, sets their State, comments on them and checks the connection; the rest of
 * the Tracker gateway comes with later GitHub work.
 */
export function createHttpGitHubGateway(
  credentials: CredentialProvider = createGitHubCredentialProvider(),
  send: (url: URL, init: RequestInit) => Promise<Response> = fetch,
): TrackerGateway {
  let lastSource: CredentialSource | null = null;

  /**
   * Calls GitHub's REST API at `url` (a path, or a full URL such as a next page's), sending any `body` as JSON, answering
   * its JSON and response; with `optional`, answers null instead when GitHub says the resource isn't there, as for a
   * feature the repository lacks.
   */
  async function call<T>(url: string, options?: CallOptions & { optional?: false }): Promise<{ json: T; res: Response }>;
  async function call<T>(url: string, options: CallOptions & { optional: true }): Promise<{ json: T; res: Response } | null>;
  async function call<T>(url: string, { method = "GET", body, optional = false }: CallOptions & { optional?: boolean } = {}): Promise<{ json: T; res: Response } | null> {
    const { authorization, source } = await credentials.get();
    lastSource = source;
    const headers: Record<string, string> = {
      authorization,
      accept: "application/vnd.github+json",
      "x-github-api-version": API_VERSION,
      "user-agent": "claude-code-factory",
      ...(body && { "content-type": "application/json" }),
    };
    let res: Response;
    try {
      res = await send(new URL(url, API), { method, headers, body: body && JSON.stringify(body) });
    } catch (e) {
      throw new TrackerError(`Couldn't reach GitHub: ${(e as Error).message}`, "unreachable");
    }
    const json = res.headers.get("content-type")?.includes("json") ? ((await res.json()) as T & { message?: string }) : null;
    if (res.status === 401) {
      credentials.invalidate();
      throw new TrackerError("GitHub rejected the credentials (HTTP 401). Run `gh auth login` or update the Keychain PAT.", "rejected");
    }
    if (res.status >= 500) throw new TrackerError(`GitHub is unavailable (HTTP ${res.status}).`, "unreachable");
    // GitHub answers a missing scope or an exhausted rate limit with 403 (or 429).
    if (res.status === 403 || res.status === 429) throw new TrackerError(`GitHub denied access: ${json?.message?.replace(/\.$/, "") ?? `HTTP ${res.status}`}.`, "rejected");
    if (optional && (res.status === 404 || res.status === 410)) return null;
    if (!res.ok || !json) throw new TrackerError(json?.message ?? `GitHub returned HTTP ${res.status}.`);
    return { json, res };
  }

  // Who the user is, by credential, so a different sign-in is looked up afresh.
  const logins = new Map<string, Promise<string>>();

  /** The signed-in user's login. */
  async function me(): Promise<string> {
    const { authorization } = await credentials.get();
    let login = logins.get(authorization);
    if (!login) {
      login = call<{ login: string }>("/user").then(({ json }) => json.login);
      login.catch(() => logins.delete(authorization)); // retry next time
      logins.set(authorization, login);
    }
    return login;
  }

  /** The whole listing that starts with `first`, following GitHub's `next` links. */
  async function withLaterPages<T>(first: { json: T[]; res: Response }): Promise<T[]> {
    const items = [...first.json];
    for (let url = nextPage(first.res); url; ) {
      const page = await call<T[]>(url);
      items.push(...page.json);
      url = nextPage(page.res);
    }
    return items;
  }

  /** Every page of a listing. */
  const allPages = async <T>(path: string) => withLaterPages(await call<T[]>(path));

  /** Every page of a listing, or null when GitHub says it isn't there, as where the repository lacks the feature. */
  async function optionalPages<T>(path: string): Promise<T[] | null> {
    const first = await call<T[]>(path, { optional: true });
    return first && withLaterPages(first);
  }

  /**
   * Each issue's open Predecessors (the issues it is blocked by, from any repository), a few requests at a time; none
   * where the repository has no issue dependencies.
   */
  async function openPredecessors(repo: string, issues: Issue[]): Promise<Predecessor[][]> {
    const found: Predecessor[][] = issues.map(() => []);
    // GitHub counts the open issues an issue is blocked by as it lists it, sparing a call for each one that isn't Blocked.
    const queue = issues.flatMap((issue, at) => (issue.issue_dependencies_summary?.blocked_by === 0 ? [] : [{ issue, at }]));
    let available = true;
    const worker = async () => {
      for (let next = queue.shift(); next && available; next = queue.shift()) {
        const blockedBy = await optionalPages<LinkedIssue>(`/repos/${repoPath(repo)}/issues/${next.issue.number}/dependencies/blocked_by?per_page=${PAGE_SIZE}`);
        if (!blockedBy) available = false; // the repository has no issue dependencies, so none of its issues has any
        else found[next.at] = blockedBy.filter(p => p.state === "open").map(p => ({ id: p.number, title: p.title, url: p.html_url }));
      }
    };
    await Promise.all(Array.from({ length: CONCURRENT_REQUESTS }, worker));
    return available ? found : issues.map(() => []);
  }

  return {
    async listMyActiveWorkItems({ scope: repo }: TrackerScope): Promise<ListedWorkItem[]> {
      const login = await me();
      const listWithPredecessors = async () => {
        const issues = (await allPages<Issue>(`/repos/${repoPath(repo)}/issues?state=open&assignee=${enc(login)}&per_page=${PAGE_SIZE}`)).filter(i => !i.pull_request);
        const predecessors = await openPredecessors(repo, issues);
        return issues.map((i, at) => toWorkItem(repo, i, predecessors[at]!));
      };
      return listWithPredecessors().catch(e => {
        // Name the repository GitHub refused, such as one that doesn't exist or the user can't read.
        throw e instanceof TrackerError && !e.kind ? new TrackerError(`${repo}: ${e.message}`) : e;
      });
    },

    async listRepos(): Promise<TrackerRepo[]> {
      throw new TrackerError("GitHub repositories come from Settings, not from GitHub.");
    },

    async listChildren({ scope: repo, number }: WorkItemRef): Promise<Child[]> {
      const subIssues = (await optionalPages<LinkedIssue>(`/repos/${repoPath(repo)}/issues/${number}/sub_issues?per_page=${PAGE_SIZE}`)) ?? [];
      return subIssues.map((i, order) => ({
        id: i.number,
        title: i.title,
        type: i.type?.name ?? "Issue",
        state: i.state === "open" ? GITHUB_OPEN : GITHUB_CLOSED,
        closed: i.state === "closed",
        url: i.html_url,
        order, // GitHub lists sub-issues in the order the user arranged them
      }));
    },

    async listStates(): Promise<AllowedState[]> {
      return GITHUB_STATES.map(({ name, closed }) => ({ name, closed }));
    },

    async listWorkItemStates(): Promise<WorkItemTypeStates[]> {
      return GITHUB_WORK_ITEM_STATES;
    },

    // Closes the issue with the State's reason, or reopens it; nothing is written when it's already in that State.
    async setState({ scope: repo, number }: WorkItemRef, state: string): Promise<void> {
      const target = GITHUB_STATES.find(s => s.name === state);
      if (!target) throw new TrackerError(`A GitHub issue can't be in the State "${state}".`);
      const path = `/repos/${repoPath(repo)}/issues/${number}`;
      const { json: current } = await call<{ state: string; state_reason?: string | null }>(path);
      // A reopened issue's reason is "reopened"; it counts as plain open. One closed without a reason counts as completed.
      if (current.state === target.state && (target.state === "open" || (current.state_reason ?? "completed") === target.reason)) return;
      await call(path, { method: "PATCH", body: target.state === "open" ? { state: "open" } : { state: "closed", state_reason: target.reason } });
    },

    // GitHub's issues API takes a pull request's number too, so it checks first that the number is still an issue.
    async addComment({ scope: repo, number }: WorkItemRef, markdown: string): Promise<void> {
      const path = `/repos/${repoPath(repo)}/issues/${number}`;
      const { json: issue } = await call<Issue>(path);
      if (issue.pull_request) throw new TrackerError(`${repo}#${number} is a pull request, not an issue.`);
      await call(`${path}/comments`, { method: "POST", body: { body: markdown } });
    },

    async checkConnection(): Promise<void> {
      await call("/user");
    },

    signedInWith: () => lastSource,
  };
}

/** The URL of the listing's next page, from GitHub's `link` header; null on the last page. */
const nextPage = (res: Response) => /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1] ?? null;

function toWorkItem(repo: string, i: Issue, predecessors: Predecessor[]): ListedWorkItem {
  return {
    tracker: "github",
    number: i.number,
    title: i.title,
    type: i.type?.name ?? "Issue",
    state: GITHUB_OPEN, // the board lists only open issues as Work Items
    tags: i.labels.map(l => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean),
    project: repo,
    sprint: i.milestone?.title ?? null,
    url: i.html_url,
    predecessors,
    createdAt: i.created_at,
  };
}
