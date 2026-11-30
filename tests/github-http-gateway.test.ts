import { describe, expect, test } from "bun:test";
import type { Credential, CredentialProvider } from "../src/server/credentials.ts";
import { createHttpGitHubGateway } from "../src/server/github/http-gateway.ts";
import { TrackerError } from "../src/server/tracker.ts";

/** Credentials that always sign with `credential`, counting invalidations. */
function credentials(credential: Credential = { authorization: "Bearer gho_tok", source: "gh" }) {
  const provider = { invalidated: 0, get: async () => credential, invalidate: () => void provider.invalidated++ };
  return provider satisfies CredentialProvider;
}

/** A gateway whose requests GitHub answers with `answer`, recording each request's URL, method, headers and JSON body. */
function gateway(answer: (url: URL, init: RequestInit) => Response | Promise<Response>, creds = credentials()) {
  const requests: { url: URL; method: string; headers: Record<string, string>; body: unknown }[] = [];
  const github = createHttpGitHubGateway(creds, async (url, init) => {
    requests.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined });
    return answer(url, init);
  });
  return { github, requests };
}

const scope = { tracker: "github" as const, scope: "octo/web", projects: ["octo/web"] };

const issue = (number: number, more: object = {}) => ({
  number,
  title: `Issue ${number}`,
  html_url: `https://github.com/octo/web/issues/${number}`,
  labels: [],
  milestone: null,
  created_at: "2026-03-01T09:30:00Z",
  ...more,
});

describe("The HTTP GitHub Gateway lists Work Items", () => {
  test("as the repository's open issues assigned to the signed-in user, never its pull requests", async () => {
    const { github, requests } = gateway(url =>
      url.pathname === "/user"
        ? Response.json({ login: "octocat" })
        : Response.json([
            issue(1, { labels: [{ name: "bug" }, "ui"], milestone: { title: "v1" }, type: { name: "Bug" } }),
            issue(2, { pull_request: { url: "https://api.github.com/repos/octo/web/pulls/2" } }),
            issue(3, { type: null, created_at: "2025-12-31T23:59:59Z" }),
          ]),
    );

    expect(await github.listMyActiveWorkItems(scope)).toEqual([
      {
        tracker: "github", number: 1, title: "Issue 1", type: "Bug", state: "Open", tags: ["bug", "ui"], project: "octo/web",
        sprint: "v1", url: "https://github.com/octo/web/issues/1", predecessors: [], createdAt: "2026-03-01T09:30:00Z",
      },
      {
        tracker: "github", number: 3, title: "Issue 3", type: "Issue", state: "Open", tags: [], project: "octo/web",
        sprint: null, url: "https://github.com/octo/web/issues/3", predecessors: [], createdAt: "2025-12-31T23:59:59Z",
      },
    ]);
    const listing = requests.find(r => r.url.pathname === "/repos/octo/web/issues")!;
    expect(Object.fromEntries(listing.url.searchParams)).toEqual({ state: "open", assignee: "octocat", per_page: "100" });
    expect(listing.headers.authorization).toBe("Bearer gho_tok");
  });

  test("across every page, looking the user up once", async () => {
    const next = "https://api.github.com/repositories/1/issues?state=open&assignee=octocat&per_page=100&page=2";
    const { github, requests } = gateway(url => {
      if (url.pathname === "/user") return Response.json({ login: "octocat" });
      if (url.searchParams.get("page") === "2") return Response.json([issue(2)]);
      return Response.json([issue(1)], { headers: { link: `<${next}>; rel="next", <${next}>; rel="last"` } });
    });

    expect((await github.listMyActiveWorkItems(scope)).map(w => w.number)).toEqual([1, 2]);
    expect((await github.listMyActiveWorkItems(scope)).map(w => w.number)).toEqual([1, 2]);
    expect(requests.filter(r => r.url.pathname === "/user")).toHaveLength(1);
  });
});

describe("The HTTP GitHub Gateway sets an issue's State", () => {
  const workItem = { tracker: "github" as const, scope: "octo/web", project: "octo/web", number: 12 };
  /** GitHub gitHubHolding issue #12 in `state` (with `reason`), answering a change with `onPatch`. */
  const gitHubHolding = (state: string, reason: string | null, onPatch: () => Response = () => Response.json(issue(12))) =>
    gateway((url, init) => (init.method === "PATCH" ? onPatch() : Response.json(issue(12, { state, state_reason: reason }))));
  const patches = (requests: { method: string; url: URL; body: unknown }[]) =>
    requests.filter(r => r.method === "PATCH").map(r => ({ path: r.url.pathname, body: r.body }));

  test("offering open, closed as completed and closed as not planned for every type", async () => {
    const { github, requests } = gateway(() => Response.json({}));
    expect(await github.listStates({ tracker: "github", scope: "octo/web", project: "octo/web" }, "Bug")).toEqual([
      { name: "Open", closed: false },
      { name: "Closed as completed", closed: true },
      { name: "Closed as not planned", closed: true },
    ]);
    expect(requests).toEqual([]);
  });

  test("closing an open issue with the State's reason", async () => {
    const { github, requests } = gitHubHolding("open", null);
    await github.setState(workItem, "Closed as not planned");
    expect(patches(requests)).toEqual([{ path: "/repos/octo/web/issues/12", body: { state: "closed", state_reason: "not_planned" } }]);
  });

  test("changing a closed issue's reason", async () => {
    const { github, requests } = gitHubHolding("closed", "not_planned");
    await github.setState(workItem, "Closed as completed");
    expect(patches(requests)).toEqual([{ path: "/repos/octo/web/issues/12", body: { state: "closed", state_reason: "completed" } }]);
  });

  test("reopening a closed issue", async () => {
    const { github, requests } = gitHubHolding("closed", "completed");
    await github.setState(workItem, "Open");
    expect(patches(requests)).toEqual([{ path: "/repos/octo/web/issues/12", body: { state: "open" } }]);
  });

  test("writing nothing when the issue is already in that State", async () => {
    for (const [state, reason, name] of [["open", null, "Open"], ["open", "reopened", "Open"], ["closed", "completed", "Closed as completed"], ["closed", "not_planned", "Closed as not planned"], ["closed", null, "Closed as completed"]] as const) {
      const { github, requests } = gitHubHolding(state, reason);
      await github.setState(workItem, name);
      expect(patches(requests)).toEqual([]);
    }
  });

  test("refusing a State GitHub doesn't have, without asking GitHub", async () => {
    const { github, requests } = gitHubHolding("open", null);
    const error = await github.setState(workItem, "Active").catch(e => e);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.message).toContain("Active");
    expect(requests).toEqual([]);
  });

  test("throwing GitHub's reason when it denies the change", async () => {
    const { github } = gitHubHolding("open", null, () => Response.json({ message: "Must have admin rights to Repository." }, { status: 403 }));
    const error = await github.setState(workItem, "Closed as completed").catch(e => e);
    expect(error.message).toBe("GitHub denied access: Must have admin rights to Repository.");
  });

  test("throwing GitHub's reason when it refuses", async () => {
    const { github } = gitHubHolding("open", null, () => Response.json({ message: "Validation Failed" }, { status: 422 }));
    const error = await github.setState(workItem, "Closed as completed").catch(e => e);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.kind).toBeUndefined();
    expect(error.message).toBe("Validation Failed");
  });
});

describe("The HTTP GitHub Gateway comments on an issue", () => {
  const workItem = { tracker: "github" as const, scope: "octo/web", project: "octo/web", number: 12 };
  /** GitHub holding #12 as `held` (an issue unless told otherwise), answering a new comment with `onPost`. */
  const gitHubHolding = (held: object = issue(12), onPost: () => Response = () => Response.json({ id: 1 }, { status: 201 })) =>
    gateway((url, init) => (init.method === "POST" ? onPost() : Response.json(held)));
  const posts = (requests: { method: string; url: URL; body: unknown }[]) =>
    requests.filter(r => r.method === "POST").map(r => ({ path: r.url.pathname, body: r.body }));

  test("adding the Markdown as a comment on the issue", async () => {
    const { github, requests } = gitHubHolding();
    await github.addComment(workItem, "**Claude Code · Features › Analyze**\n\nDone.");
    expect(posts(requests)).toEqual([{ path: "/repos/octo/web/issues/12/comments", body: { body: "**Claude Code · Features › Analyze**\n\nDone." } }]);
  });

  test("refusing to comment on a pull request", async () => {
    const { github, requests } = gitHubHolding(issue(12, { pull_request: { url: "https://api.github.com/repos/octo/web/pulls/12" } }));
    const error = await github.addComment(workItem, "Done.").catch(e => e);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.message).toBe("octo/web#12 is a pull request, not an issue.");
    expect(posts(requests)).toEqual([]);
  });

  test("throwing GitHub's reason when it refuses", async () => {
    const { github } = gitHubHolding(issue(12), () => Response.json({ message: "Issue is locked" }, { status: 422 }));
    const error = await github.addComment(workItem, "Done.").catch(e => e);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.kind).toBeUndefined();
    expect(error.message).toBe("Issue is locked");
  });
});

describe("The HTTP GitHub Gateway reads Predecessors", () => {
  const predecessor = (repo: string, number: number, state: "open" | "closed") => ({
    number,
    title: `Predecessor ${number}`,
    html_url: `https://github.com/${repo}/issues/${number}`,
    state,
  });

  test("as the open issues each Work Item is blocked by, from any repository, asking only about those GitHub counts as Blocked", async () => {
    const { github, requests } = gateway(url => {
      if (url.pathname === "/user") return Response.json({ login: "octocat" });
      if (url.pathname === "/repos/octo/web/issues/1/dependencies/blocked_by")
        return Response.json([predecessor("octo/api", 7, "open"), predecessor("octo/web", 3, "closed"), predecessor("octo/web", 2, "open")]);
      if (url.pathname === "/repos/octo/web/issues")
        return Response.json([
          issue(1, { issue_dependencies_summary: { blocked_by: 2, total_blocked_by: 3, blocking: 0, total_blocking: 0 } }),
          issue(4, { issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 1, blocking: 0, total_blocking: 0 } }),
        ]);
      return Response.json({ message: "Not Found" }, { status: 404 });
    });

    const items = await github.listMyActiveWorkItems(scope);

    expect(Object.fromEntries(items.map(w => [w.number, w.predecessors]))).toEqual({
      1: [
        { id: 7, title: "Predecessor 7", url: "https://github.com/octo/api/issues/7" },
        { id: 2, title: "Predecessor 2", url: "https://github.com/octo/web/issues/2" },
      ],
      4: [],
    });
    expect(requests.filter(r => r.url.pathname.endsWith("/blocked_by")).map(r => r.url.pathname)).toEqual(["/repos/octo/web/issues/1/dependencies/blocked_by"]);
  });

  test("as none where the repository has no issue dependencies, without failing the listing or asking about every issue", async () => {
    const { github, requests } = gateway(url => {
      if (url.pathname === "/user") return Response.json({ login: "octocat" });
      if (url.pathname === "/repos/octo/web/issues") return Response.json(Array.from({ length: 20 }, (_, n) => issue(n + 1)));
      return Response.json({ message: "Not Found" }, { status: 404 });
    });

    const items = await github.listMyActiveWorkItems(scope);

    expect(items.map(w => w.predecessors)).toEqual(Array.from({ length: 20 }, () => []));
    expect(requests.filter(r => r.url.pathname.endsWith("/blocked_by")).length).toBeLessThanOrEqual(4);
  });

  test("still failing the listing when GitHub refuses to say what blocks an issue for any other reason", async () => {
    const { github } = gateway(url => {
      if (url.pathname === "/user") return Response.json({ login: "octocat" });
      if (url.pathname === "/repos/octo/web/issues") return Response.json([issue(1)]);
      return new Response("<html>", { status: 502, headers: { "content-type": "text/html" } });
    });

    expect((await github.listMyActiveWorkItems(scope).catch(e => e)).kind).toBe("unreachable");
  });
});

describe("The HTTP GitHub Gateway reads Children", () => {
  const ref = { tracker: "github" as const, scope: "octo/web", project: "octo/web", number: 10 };
  const sub = (repo: string, number: number, more: object) => ({
    number,
    title: `Sub ${number}`,
    html_url: `https://github.com/${repo}/issues/${number}`,
    ...more,
  });

  test("as the issue's sub-issues, in GitHub's order, with their State, across every page", async () => {
    const next = "https://api.github.com/repos/octo/web/issues/10/sub_issues?per_page=100&page=2";
    const { github } = gateway(url => {
      if (url.searchParams.get("page") === "2") return Response.json([sub("octo/web", 33, { state: "closed", state_reason: "not_planned", type: null })]);
      return Response.json(
        [
          sub("octo/web", 31, { state: "open", state_reason: null, type: { name: "Task" } }),
          sub("octo/api", 5, { state: "closed", state_reason: "completed" }),
        ],
        { headers: { link: `<${next}>; rel="next"` } },
      );
    });

    expect(await github.listChildren(ref)).toEqual([
      { id: 31, title: "Sub 31", type: "Task", state: "Open", closed: false, url: "https://github.com/octo/web/issues/31", order: 0 },
      { id: 5, title: "Sub 5", type: "Issue", state: "Closed", closed: true, url: "https://github.com/octo/api/issues/5", order: 1 },
      { id: 33, title: "Sub 33", type: "Issue", state: "Closed", closed: true, url: "https://github.com/octo/web/issues/33", order: 2 },
    ]);
  });

  test("as none where the repository has no sub-issues", async () => {
    const { github } = gateway(() => Response.json({ message: "Not Found" }, { status: 404 }));
    expect(await github.listChildren(ref)).toEqual([]);
  });
});

describe("The HTTP GitHub Gateway classifies failures", () => {
  const check = (answer: () => Response | Promise<Response>, creds = credentials()) => gateway(answer, creds).github.checkConnection("octo/web").catch(e => e);

  test("as rejected when GitHub answers 401, forgetting the credential", async () => {
    const creds = credentials();
    const error = await check(() => Response.json({ message: "Bad credentials" }, { status: 401 }), creds);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.kind).toBe("rejected");
    expect(creds.invalidated).toBe(1);
  });

  test("as rejected when GitHub denies access", async () => {
    const error = await check(() => Response.json({ message: "API rate limit exceeded" }, { status: 403 }));
    expect(error.kind).toBe("rejected");
    expect(error.message).toBe("GitHub denied access: API rate limit exceeded.");
  });

  test("as unreachable when the request can't be sent, or GitHub answers with a server error", async () => {
    expect((await check(() => Promise.reject(new Error("getaddrinfo ENOTFOUND")))).message).toBe("Couldn't reach GitHub: getaddrinfo ENOTFOUND");
    const error = await check(() => new Response("<html>", { status: 502, headers: { "content-type": "text/html" } }));
    expect(error.kind).toBe("unreachable");
  });

  test("as nothing to do with the connection when GitHub answers with any other error", async () => {
    const error = await gateway(url => (url.pathname === "/user" ? Response.json({ login: "octocat" }) : Response.json({ message: "Not Found" }, { status: 404 })))
      .github.listMyActiveWorkItems(scope)
      .catch(e => e);
    expect(error.kind).toBeUndefined();
    expect(error.message).toBe("octo/web: Not Found");
  });

  test("and reports which credential signed its calls", async () => {
    const { github } = gateway(() => Response.json({ login: "octocat" }), credentials({ authorization: "Bearer ghp", source: "pat" }));
    expect(github.signedInWith()).toBeNull();
    await github.checkConnection("octo/web");
    expect(github.signedInWith()).toBe("pat");
  });
});
