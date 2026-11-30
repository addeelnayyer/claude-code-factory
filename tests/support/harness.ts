import { createApp } from "../../src/server/app.ts";
import { createPatStore, type PatStore } from "../../src/server/pat-store.ts";
import { isActive, STARTED_SQL, type RunStatus } from "../../src/server/board.ts";
import { openDatabase } from "../../src/server/db.ts";
import { DEFAULT_CHIME_INTERVAL, type CreationCutoff } from "../../src/server/settings.ts";
import { changingWorktrees } from "../../src/server/work-item-folder.ts";
import { FakeAdoGateway } from "./fake-ado.ts";
import { FakeChimePlayer } from "./fake-chime.ts";
import { FakeGitHubGateway } from "./fake-github.ts";
import { FakeClaudeRunner } from "./fake-claude.ts";
import { FakeModelSource } from "./fake-models.ts";
import { FakeAllowlistProposer } from "./fake-proposer.ts";
import { FakePushSender } from "./fake-push.ts";
import { FakeSignInCheck } from "./fake-sign-in.ts";

/** Calls `check` until it returns a value, failing with `timeoutMessage` after `timeoutMs`. */
export async function pollUntil<T>(timeoutMs: number, timeoutMessage: string, check: () => Promise<{ value: T } | null>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await check();
    if (found) return found.value;
    if (Date.now() > deadline) throw new Error(timeoutMessage);
    await Bun.sleep(5);
  }
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;

/**
 * The in-process app on a fresh SQLite database (in memory unless `dbPath` is given), with fake ADO and GitHub gateways, a
 * scripted fake Claude Runner, Allowlist Proposer, sign-in check (`signIn`, Connected unless a test says otherwise) and Model Source (`models`, if given, so a test can script it before the
 * board first asks), a Push Sender that records what it sends, and a Chime Player that counts what it plays (one that
 * can't play sound with `chimeUnavailable`), and the PAT store whose setup commands the board shows (`pats`, macOS's
 * Keychain unless a test says otherwise; it never runs a command); `instanceName` names the Instance, and `minuteMs` shortens a minute so the
 * board polls its Trackers, and chimes again, within a test.
 * Tests talk to it only through HTTP requests and the SSE stream; `app` is there for the flow tests, which serve it to a browser.
 */
export async function createHarness(
  opts: { dbPath?: string; instanceName?: string; minuteMs?: number; models?: FakeModelSource; chimeUnavailable?: boolean; pats?: PatStore } = {},
) {
  const db = openDatabase(opts.dbPath ?? ":memory:");
  const ado = new FakeAdoGateway();
  const github = new FakeGitHubGateway();
  const claude = new FakeClaudeRunner();
  const proposer = new FakeAllowlistProposer();
  const models = opts.models ?? new FakeModelSource();
  const push = new FakePushSender();
  const chime = new FakeChimePlayer(!opts.chimeUnavailable);
  const signIn = new FakeSignInCheck();
  const stopPolling = new AbortController();
  const app = createApp({
    db,
    trackers: { ado, github },
    claude,
    proposer,
    models,
    signIn,
    push,
    chime,
    pats: opts.pats ?? createPatStore({ run: async () => ({ exitCode: 1, stdout: "" }), platform: "darwin" }),
    instanceName: opts.instanceName,
    minuteMs: opts.minuteMs,
    stop: stopPolling.signal,
  });

  /** Sends `body` as JSON; with `raw`, sends the string as-is (still labelled JSON). */
  async function request(method: string, path: string, body?: unknown, { raw = false } = {}) {
    const res = await app.request(path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : raw ? String(body) : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** The Work Item's latest Run, once it has ended, waiting up to `timeoutMs`. */
  async function settledRun(workItemId: number, timeoutMs = 2000) {
    return pollUntil(timeoutMs, `#${workItemId} has no ended Run within ${timeoutMs}ms`, async () => {
      const runs = (await request("GET", `/api/work-items/${workItemId}/runs`)).body.runs as { status: RunStatus }[];
      const latest = runs.at(-1);
      return latest && !isActive(latest.status) ? { value: latest as any } : null;
    });
  }

  /** The name of the Bucket holding the Work Item, or undefined while it's in the Backlog. */
  async function bucketOf(workItemId: number): Promise<string | undefined> {
    const { pipelines } = (await request("GET", "/api/board")).body;
    return pipelines.flatMap((p: any) => p.buckets).find((b: any) => b.workItems.some((w: any) => w.id === workItemId))?.name;
  }

  /** The Prompt Bucket's Allowlist review, once Claude is no longer proposing, waiting up to `timeoutMs`. */
  async function proposal(bucketId: number, timeoutMs = 1000) {
    return pollUntil(timeoutMs, `Bucket ${bucketId} is still proposing after ${timeoutMs}ms`, async () => {
      const { pipelines } = (await request("GET", "/api/board")).body;
      const bucket = pipelines.flatMap((p: any) => p.buckets).find((b: any) => b.id === bucketId);
      return bucket?.review?.status !== "proposing" ? { value: bucket?.review } : null;
    });
  }

  return {
    app,
    ado,
    github,
    claude,
    proposer,
    models,
    signIn,
    push,
    chime,
    request,
    settledRun,
    proposal,
    bucketOf,
    /** Waits up to `timeoutMs` until the Work Item is in the named Bucket, as a finished Run advances it. */
    arrivesIn: (workItemId: number, bucket: string, timeoutMs = 2000) =>
      pollUntil(timeoutMs, `#${workItemId} didn't reach ${bucket} within ${timeoutMs}ms`, async () =>
        (await bucketOf(workItemId)) === bucket ? { value: true } : null,
      ),
    /** The Work Item's Runs, oldest first, once it has `count` and all have ended, waiting up to `timeoutMs`. */
    endedRuns: (workItemId: number, count: number, timeoutMs = 2000) =>
      pollUntil(timeoutMs, `#${workItemId} didn't end ${count} Runs within ${timeoutMs}ms`, async () => {
        const runs = (await request("GET", `/api/work-items/${workItemId}/runs`)).body.runs as { status: RunStatus }[];
        return runs.length === count && !runs.some(r => isActive(r.status)) ? { value: runs as any[] } : null;
      }),
    /** The Sticky Notifications sent since last taken, waiting up to `timeoutMs` for at least one. */
    nextPushes: (timeoutMs = 2000) =>
      pollUntil(timeoutMs, `no Sticky Notification was sent within ${timeoutMs}ms`, async () => {
        const sent = push.take();
        return sent.length ? { value: sent } : null;
      }),
    /** Accepts the Prompt Bucket's proposed Allowlist as it is, once Claude has proposed it, so the Bucket takes Work Items. */
    async review(bucketId: number) {
      const review = await proposal(bucketId);
      const res = await request("POST", `/api/buckets/${bucketId}/allowlist/review`, { patterns: review.entries.map((e: any) => e.pattern) });
      if (res.status !== 200) throw new Error(`review of Bucket ${bucketId} failed: ${res.body.error}`);
    },
    /** Lines Up the Backlog Work Items for the Pipeline, or stops Lining them Up when it's null. */
    lineUp: (workItemIds: number[], pipelineId: number | null) => request("PUT", "/api/backlog/lined-up", { workItemIds, pipelineId }),
    /**
     * Adds Buckets to the Pipeline in order, answering their ids: "=State" makes a Status Bucket named after the state,
     * "?Name" a Prompt Bucket whose Allowlist isn't reviewed (so a Work Item doesn't advance into it on its own), anything
     * else a reviewed Prompt Bucket.
     */
    async addBuckets(pipelineId: number, specs: string[]) {
      const ids: number[] = [];
      for (const spec of specs) {
        const name = spec.replace(/^[=?]/, "");
        const body = spec.startsWith("=") ? { name, state: name } : { name, prompt: `${name} {workItem}.` };
        const res = await request("POST", `/api/pipelines/${pipelineId}/buckets`, body);
        if (res.status !== 201) throw new Error(`adding Bucket ${name} failed: ${res.body.error}`);
        if ("prompt" in body && !spec.startsWith("?")) await this.review(res.body.id);
        ids.push(res.body.id);
      }
      return ids;
    },
    get: (path: string) => request("GET", path),
    /** GETs `path` as the browser would, answering the Response itself, for what isn't JSON. */
    fetch: (path: string) => app.request(path),
    put: (path: string, body: unknown) => request("PUT", path, body),
    patch: (path: string, body: unknown) => request("PATCH", path, body),
    post: (path: string, body?: unknown) => request("POST", path, body),
    del: (path: string) => request("DELETE", path),
    /** Subscribes to the SSE stream; call before the action whose events you want to see. */
    events: () => subscribe(app.request.bind(app)),
    /** Saves the given settings, so the Backlog has something to load. */
    configure: (
      projects: string[],
      {
        organization = "contoso",
        repositories = [],
        runLimit = 10,
        readyTag = "ready-for-agent",
        pollInterval = 5,
        chime = true,
        chimeInterval = DEFAULT_CHIME_INTERVAL,
        creationCutoff,
        unblockingStates,
      }: {
        organization?: string;
        repositories?: string[];
        runLimit?: number;
        readyTag?: string;
        pollInterval?: number;
        chime?: boolean;
        chimeInterval?: number;
        creationCutoff?: CreationCutoff;
        unblockingStates?: Record<string, string[]>;
      } = {},
    ) =>
      request("PUT", "/api/settings", {
        organization,
        projects,
        repositories,
        runLimit,
        readyTag,
        pollInterval,
        chime,
        chimeInterval,
        creationCutoff,
        unblockingStates,
      }),
    /**
     * Closes the database once the board's background work is done: each started Run is held by Claude (a held Run stays
     * started, as if the orchestrator stopped under it), rather than still readying its folder or ending, and no worktree
     * change, such as a Clean Up's, is under way. Gives up after 10s.
     */
    async close() {
      stopPolling.abort();
      const deadline = Date.now() + 10_000;
      const started = () => (db.query(`SELECT COUNT(*) AS n FROM run WHERE status IN ${STARTED_SQL}`).get() as { n: number }).n;
      while ((started() !== claude.live || changingWorktrees()) && Date.now() < deadline) await Bun.sleep(5);
      db.close();
    },
  };
}

type SseEvent = { event: string; data: unknown };

async function subscribe(fetchApp: (input: string, init?: RequestInit) => Response | Promise<Response>) {
  const abort = new AbortController();
  const res = await fetchApp("/api/events", { signal: abort.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const received: SseEvent[] = [];
  let buffer = "";

  async function pump() {
    const chunk = await reader.read();
    if (chunk.done) throw new Error("SSE stream ended");
    buffer += chunk.value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(raw)?.[1];
      const data = /^data: (.*)$/m.exec(raw)?.[1];
      if (event) received.push({ event, data: data ? JSON.parse(data) : null });
    }
  }

  return {
    /** Resolves with the first event of this name, waiting up to `timeoutMs`. */
    async next(name: string, timeoutMs = 1000): Promise<SseEvent> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const i = received.findIndex(e => e.event === name);
        if (i >= 0) return received.splice(i, 1)[0]!;
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`no "${name}" event within ${timeoutMs}ms`);
        await Promise.race([pump(), Bun.sleep(left)]);
      }
    },
    /** Every event of this name received within `settleMs`, oldest first; for checking that one didn't come. */
    async take(name: string, settleMs = 20): Promise<SseEvent[]> {
      const deadline = Date.now() + settleMs;
      for (let left = settleMs; left > 0; left = deadline - Date.now()) await Promise.race([pump(), Bun.sleep(left)]);
      const taken = received.filter(e => e.event === name);
      received.splice(0, received.length, ...received.filter(e => e.event !== name));
      return taken;
    },
    close: () => abort.abort(),
  };
}
