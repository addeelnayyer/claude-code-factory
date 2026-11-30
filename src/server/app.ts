import type { Database } from "bun:sqlite";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { validator } from "hono/validator";
import { azLoginCommand } from "./ado/credentials.ts";
import { parseAllowlist, saveAllowlist } from "./allowlist.ts";
import { createProposals } from "./allowlist-proposals.ts";
import { awaitFirstChecks, endArrivals, endStaleArrivals, listArrivals, parsePass } from "./arrivals.ts";
import { createApprovals, parseAnswer, type Answered } from "./approvals.ts";
import { parseSkip, pendingQuestions } from "./questions.ts";
import { listBacklog, parseBacklogOrder, pruneBacklog, refreshBacklog, type BacklogFilter, type BacklogOrder, type RefreshResult } from "./backlog.ts";
import { createChime, type ChimePlayer } from "./chime.ts";
import { cleanUp, cleanUpLosses, parseConfirmedLosses } from "./clean-up.ts";
import type { ModelSource } from "./claude/models.ts";
import type { AllowlistProposer } from "./claude/proposer.ts";
import type { ClaudeRunner } from "./claude/runner.ts";
import type { PushSender } from "./push/sender.ts";
import { EventBus } from "./events.ts";
import { GitError } from "./git.ts";
import { GITHUB_CALLS } from "./github/http-gateway.ts";
import { manifestFor } from "./instance.ts";
import { createIntake, lineUp, parseLineUp } from "./lined-up.ts";
import { createPoller } from "./polling.ts";
import {
  addBucket,
  copyPipeline,
  createPipeline,
  deleteBucket,
  deletePipeline,
  listBindingStates,
  listPipelineStates,
  parseBucket,
  parseCopy,
  parsePipeline,
  readBoard,
  reorderBucket,
  updateBucket,
  type StateSource,
} from "./pipelines.ts";
import { deleteRepoBinding, listRepoBindings, parseRepoBinding, saveRepoBinding } from "./repo-bindings.ts";
import { createModelCatalog } from "./model-catalog.ts";
import { createMoves } from "./moves.ts";
import type { ChangeResult } from "./result.ts";
import { parseNudge } from "./nudges.ts";
import { createRuns, dismissRun, listRuns, readRun, RUN_NOT_FOUND } from "./runs.ts";
import { commitWip, discard, readChanges } from "./stopped-changes.ts";
import { NO_ORGANIZATION, NO_REPOSITORY, parseSettings, readSettings, writeSettings, type Settings } from "./settings.ts";
import { createStickyNotifications, parseSubscription } from "./sticky-notifications.ts";
import { createTrackerConnection } from "./tracker-connection.ts";
import type { PatStore } from "./pat-store.ts";
import { ADO_PAT } from "./ado/pat.ts";
import { GITHUB_PAT } from "./github/pat.ts";
import { createClaudeConnection } from "./claude-connection.ts";
import type { SignInCheck } from "./claude/sign-in.ts";
import { createUsageLimit, readUsageLimit } from "./usage-limit.ts";
import { TRACKERS, TrackerError, type Tracker, type TrackerGateways } from "./tracker.ts";
import { listUnblockingStateOptions } from "./unblocking-states.ts";
import { listChildren, listStates, setState } from "./work-items.ts";

/**
 * `trackers` holds one gateway per Tracker. `instanceName` is the Instance's name, if it was given one. The board polls
 * its Trackers until `stop` aborts; `minuteMs` is how
 * long a minute of the Poll Interval lasts (shorter only in tests).
 */
export type AppDeps = {
  db: Database;
  trackers: TrackerGateways;
  claude: ClaudeRunner;
  proposer: AllowlistProposer;
  models: ModelSource;
  /** Checks that this Instance's Claude Code can sign in, for the Claude Connection. */
  signIn: SignInCheck;
  push: PushSender;
  chime: ChimePlayer;
  /** Where this machine keeps the Trackers' fallback PATs, for the commands that store one. */
  pats: PatStore;
  instanceName?: string;
  minuteMs?: number;
  stop?: AbortSignal;
};
/** The API's routes and types, for the typed client (`hc<AppType>`). */
export type AppType = ReturnType<typeof createApp>;

/** Answers a change that may be refused: `success` builds the response when it went through. */
function respond<T extends object, R extends Response>(c: Context, result: ChangeResult<T>, success: (done: T) => R) {
  return result.ok ? success(result) : c.json({ error: result.error }, result.status);
}

/** Requests that don't change the board, though they aren't GETs: refreshes, checks and Nudges. */
const NOT_BOARD_CHANGES = [
  /^\/api\/backlog\/refresh$/,
  new RegExp(`^/api/tracker-connections/(${TRACKERS.join("|")})/check$`),
  /^\/api\/claude-connection\/check$/,
  /^\/api\/work-items\/\d+\/nudges(\/\d+\/withdraw)?$/, // Nudging a Run, and withdrawing a Nudge
];

/** Validates a JSON body with `parse`, answering 400 with its error. */
const jsonOf = <T extends object>(parse: (value: unknown) => T | { error: string }) =>
  validator("json", (value, c) => {
    const parsed = parse(value);
    return "error" in parsed ? c.json(parsed as { error: string }, 400) : (parsed as T);
  });

export function createApp({ db, trackers: untracked, claude, proposer, models, signIn, push, chime: player, pats, instanceName, minuteMs = 60_000, stop }: AppDeps) {
  const events = new EventBus();
  const notifications = createStickyNotifications({ db, push, events, instanceName });
  events.subscribe(notifications.onEvent);
  // Every call to a Tracker, from here on, updates its Tracker Connection.
  const patSetup: Record<Tracker, string> = { ado: pats.setupCommand(ADO_PAT), github: pats.setupCommand(GITHUB_PAT) };
  const connections = Object.fromEntries(TRACKERS.map(t => [t, createTrackerConnection({ tracker: t, events, patSetup: patSetup[t] })])) as Record<Tracker, ReturnType<typeof createTrackerConnection>>;
  const trackers: TrackerGateways = { ado: connections.ado.track(untracked.ado), github: connections.github.track(untracked.github, GITHUB_CALLS) };
  /**
   * Checks each Tracker the settings turn on, or point elsewhere, rather than waiting for the next Poll Interval, so a
   * lapsed sign-in is noticed straight away.
   */
  function checkTurnedOn(before: Settings | null, after: Settings) {
    for (const tracker of TRACKERS) {
      const scope = connectionScope(after, tracker);
      if (scope && scope !== (before && connectionScope(before, tracker))) void trackers[tracker].checkConnection(scope).catch(() => {});
    }
  }
  checkTurnedOn(null, readSettings(db));
  events.subscribe(createUsageLimit({ db, events }).onEvent);
  // Runs held while Claude couldn't sign in start once it can.
  const claudeConnection = createClaudeConnection({ signIn, events, onBack: () => runs.startQueued() });
  const proposals = createProposals({ db, proposer, events });
  const approvals = createApprovals({ db, events, onAsked: () => chime.asked() });
  const chime = createChime({
    player,
    waiting: approvals.waiting,
    enabled: () => readSettings(db).chime,
    intervalMs: () => readSettings(db).chimeInterval * minuteMs,
    stop,
  });
  const runs = createRuns({
    db,
    trackers,
    claude,
    events,
    approvals,
    onFinished: id => void relay(id),
    claudeConnection,
  });
  void claudeConnection.check();

  /** Answers an answered Approval or Question; once its Run needs nothing more from the user, clears its notification. */
  function settle(c: Context, answered: Answered) {
    if (answered.ok && !answered.stillWaiting) notifications.clear(answered.owner);
    return respond(c, answered, () => c.json({}, 200));
  }

  /** The configured ADO organization, for ADO actions not about one Work Item; without one, the request is refused with a 409. */
  function organization(): string {
    const { organization } = readSettings(db);
    if (!organization) throw new HTTPException(409, { message: NO_ORGANIZATION });
    return organization;
  }

  /** What saving a Repo Binding needs from Settings: the GitHub repositories, and the ADO organization when it's for ADO. */
  const bindingSettings = () => ({ repositories: readSettings(db).repositories, organization });

  /** Takes the user's action on the Work Item in the path, closing its Sticky Notification once the action has gone through. */
  async function dealWith<T extends object>(c: Context, action: (workItemId: number) => ChangeResult<T> | Promise<ChangeResult<T>>) {
    const workItemId = Number(c.req.param("id"));
    const result = await action(workItemId);
    if (result.ok) notifications.clear({ workItemId });
    return result;
  }

  // A GitHub repository is its own scope; an ADO project's is the organization.
  const states: StateSource = ({ tracker, project }) =>
    trackers[tracker].listWorkItemStates({ tracker, scope: tracker === "github" ? project : organization(), project });
  const catalog = createModelCatalog(models);
  const bucketSources = { states, models: catalog };
  const { enter, advance } = createMoves({ db, trackers, runs, onEntered: id => void relay(id) });
  const intake = createIntake({ db, enter });

  // Overlapping refreshes share one trip to the Trackers, and one intake after it, which they announce once.
  let refreshing: Promise<RefreshResult> | null = null;
  function refreshAndIntake() {
    return (refreshing ??= refreshBacklog(db, trackers)
      .then(async result => {
        if (!result.ok) return result;
        const entered = await intake();
        events.publish({ type: "backlog.refreshed", data: { count: result.count } });
        if (entered) events.publish({ type: "board.changed", data: {} });
        return result;
      })
      .finally(() => (refreshing = null)));
  }

  // Every Poll Interval the board refreshes the Backlog, as its Refresh does, and checks the Claude Connection; a tick
  // during a refresh still under way joins it rather than starting another. A tick that can't reach a Tracker changes
  // nothing for that Tracker; the next one tries again.
  const poller = createPoller({
    intervalMs: () => readSettings(db).pollInterval * minuteMs,
    tick: () => {
      void refreshAndIntake()
        .then(result => {
          for (const { tracker, error } of (result.ok && result.failures) || []) console.error(`Polling ${tracker} failed:`, error);
        })
        .catch(e => console.error("Polling the Trackers failed:", e));
      void claudeConnection.check();
    },
    stop,
  });

  /**
   * A Run finished, or a Tracker accepted a Status Bucket's state: its Work Item moves on to the next Bucket, or a Sticky
   * Notification tells the user why it didn't.
   */
  async function relay(workItemId: number) {
    const stayed = await advance(workItemId);
    if (stayed) notifications.stayed(workItemId, stayed);
    else events.publish({ type: "board.changed", data: {} });
  }

  const repoBindingJson = jsonOf(parseRepoBinding);
  const bucketJson = jsonOf(parseBucket);

  return new Hono()
    .onError((err, c) => {
      if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
      if (err instanceof TrackerError) return c.json({ error: err.message }, 502);
      if (err instanceof GitError) return c.json({ error: err.message }, 500);
      throw err;
    })

    // Any successful change may show on the board, and may let Lined Up Work Items enter: a new Ready Tag, a first Bucket
    // made ready, a Work Item just Lined Up. A Backlog refresh runs its own intake and announces itself as backlog.refreshed;
    // checking a Tracker Connection changes nothing on the board.
    .use("/api/*", async (c, next) => {
      await next();
      if (c.req.method === "GET" || !c.res.ok || NOT_BOARD_CHANGES.some(p => p.test(c.req.path))) return;
      await intake();
      events.publish({ type: "board.changed", data: {} });
    })

    .get("/api/instance", c => c.json({ name: instanceName ?? null, azLogin: azLoginCommand(), patSetup }))
    .get("/manifest.webmanifest", async c => c.json(await manifestFor(instanceName), 200, { "content-type": "application/manifest+json" }))

    .get("/api/settings", c => c.json(readSettings(db)))

    // The States the user can choose Unblocking States from.
    .get("/api/settings/unblocking-states", async c => c.json(await listUnblockingStateOptions(trackers, readSettings(db)), 200))

    // Whether this machine can play the Chime at all, whatever Settings say.
    .get("/api/chime", c => c.json({ available: player.available }, 200))

    // Each Tracker's is listed only once it's configured.
    .get("/api/tracker-connections", c => {
      const settings = readSettings(db);
      return c.json(TRACKERS.filter(t => connectionScope(settings, t)).map(t => connections[t].read()), 200);
    })

    // Tests the connection straight away; a failure is the answer, not an error. The user signs in themselves.
    .post("/api/tracker-connections/:tracker{ado|github}/check", async c => {
      const tracker = c.req.param("tracker") as Tracker;
      const scope = connectionScope(readSettings(db), tracker);
      if (!scope) throw new HTTPException(409, { message: CONNECTION_SCOPES[tracker].missing });
      await trackers[tracker].checkConnection(scope).catch(e => {
        if (!(e instanceof TrackerError)) throw e;
      });
      return c.json(connections[tracker].read(), 200);
    })

    .get("/api/claude-connection", c => c.json(claudeConnection.read(), 200))

    // Tests Claude's sign-in straight away; a failure is the answer, not an error. The user signs in themselves.
    .post("/api/claude-connection/check", async c => c.json(await claudeConnection.check(), 200))

    // Only the last reading a Run reported: Claude is never asked for one.
    .get("/api/usage-limit", c => c.json(readUsageLimit(db), 200))

    .put("/api/settings", jsonOf(parseSettings), c => {
      const settings = c.req.valid("json");
      const before = readSettings(db);
      pruneBacklog(db, before, settings);
      awaitFirstChecks(db, before, settings);
      writeSettings(db, settings);
      endStaleArrivals(db); // the Creation Cutoff may have narrowed
      checkTurnedOn(before, settings);
      runs.startQueued(); // the Run Limit may have gone up
      if (settings.pollInterval !== before.pollInterval) poller.restart();
      if (settings.chimeInterval !== before.chimeInterval) chime.restart();
      return c.json(settings, 200);
    })

    .get(
      "/api/backlog",
      validator("query", (query): BacklogFilter & { order?: BacklogOrder } => {
        // A repeated key arrives as a list: types and State may be chosen several times, the rest take their first value.
        const one = (key: string) => [query[key]].flat()[0];
        const all = (key: string) => (query[key] === undefined ? undefined : [query[key]].flat());
        return { project: one("project"), types: all("types"), tag: one("tag"), sprint: one("sprint"), linedUp: one("linedUp"), q: one("q"), state: all("state"), order: parseBacklogOrder(query.order) };
      }),
      c => {
        const { order, ...filter } = c.req.valid("query");
        return c.json(listBacklog(db, filter, order), 200);
      },
    )

    .post("/api/backlog/refresh", async c => {
      const result = await refreshAndIntake();
      if (!result.ok) return c.json({ error: result.error }, 409);
      return c.json({ count: result.count, failures: result.failures }, 200);
    })

    .put("/api/backlog/lined-up", jsonOf(parseLineUp), c => respond(c, lineUp(db, c.req.valid("json")), () => c.json({}, 200)))

    .get(
      "/api/arrivals",
      validator("query", (query): { order?: BacklogOrder } => ({ order: parseBacklogOrder(query.order) })),
      c => c.json(listArrivals(db, c.req.valid("query").order), 200),
    )

    .post("/api/arrivals/pass", jsonOf(parsePass), c => {
      endArrivals(db, c.req.valid("json").workItemIds);
      return c.json({}, 200);
    })

    .get(
      "/api/ado/repos",
      validator("query", ({ project }, c) => (typeof project === "string" && project ? { project } : c.json({ error: "Choose a project." }, 400))),
      async c => {
        const project = { tracker: "ado" as const, scope: organization(), project: c.req.valid("query").project };
        const repos = await trackers.ado.listRepos(project);
        return c.json(repos.map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)), 200);
      },
    )

    .get("/api/repo-bindings", c => c.json(listRepoBindings(db), 200))

    .post("/api/repo-bindings", repoBindingJson, async c =>
      respond(c, await saveRepoBinding(db, trackers, bindingSettings(), null, c.req.valid("json")), r => c.json(r.binding, 201)),
    )

    .put("/api/repo-bindings/:id{[0-9]+}", repoBindingJson, async c =>
      respond(c, await saveRepoBinding(db, trackers, bindingSettings(), Number(c.req.param("id")), c.req.valid("json")), r =>
        c.json(r.binding, 200),
      ),
    )

    // The States a Status Bucket could set in a Pipeline on the Repo Binding, as when picking them for a Copy.
    .get("/api/repo-bindings/:id{[0-9]+}/states", async c =>
      respond(c, await listBindingStates(db, states, Number(c.req.param("id"))), r => c.json(r.states, 200)),
    )

    .delete("/api/repo-bindings/:id{[0-9]+}", c => respond(c, deleteRepoBinding(db, Number(c.req.param("id"))), () => c.body(null, 204)))

    // The Inbox shows the Work Items whose latest Run needs the user.
    .get("/api/board", c =>
      c.json({ pipelines: readBoard(db), questions: pendingQuestions(db) }, 200),
    )

    .post("/api/pipelines", jsonOf(parsePipeline), c => respond(c, createPipeline(db, c.req.valid("json")), r => c.json({ id: r.id }, 201)))

    // A copied Bucket awaiting a proposal gets its own, as every one with a Prompt does on another Repo Binding.
    .post("/api/pipelines/:id{[0-9]+}/copy", jsonOf(parseCopy), async c =>
      respond(c, await copyPipeline(db, states, Number(c.req.param("id")), c.req.valid("json")), r => {
        r.bucketIds.forEach(proposals.propose);
        return c.json({ id: r.id }, 201);
      }),
    )

    .delete("/api/pipelines/:id{[0-9]+}", c => respond(c, deletePipeline(db, Number(c.req.param("id"))), () => c.body(null, 204)))

    .get("/api/pipelines/:id{[0-9]+}/states", async c =>
      respond(c, await listPipelineStates(db, states, Number(c.req.param("id"))), r => c.json(r.states, 200)),
    )

    .get("/api/models", async c => {
      const list = await catalog.list();
      return list.ok ? c.json({ models: list.models }, 200) : c.json({ error: list.error }, 502);
    })

    // Saving a Prompt asks for a proposed Allowlist.
    .post("/api/pipelines/:id{[0-9]+}/buckets", bucketJson, async c =>
      respond(c, await addBucket(db, bucketSources, Number(c.req.param("id")), c.req.valid("json")), r => {
        proposals.propose(r.id);
        return c.json({ id: r.id }, 201);
      }),
    )

    .put("/api/buckets/:id{[0-9]+}", bucketJson, async c => {
      const id = Number(c.req.param("id"));
      return respond(c, await updateBucket(db, bucketSources, id, c.req.valid("json")), () => {
        proposals.propose(id);
        return c.json({}, 200);
      });
    })

    .put(
      "/api/buckets/:id{[0-9]+}/position",
      validator("json", ({ position } = {}, c) =>
        Number.isInteger(position) && position >= 0
          ? { position: position as number }
          : c.json({ error: "The position must be a whole number, 0 or more." }, 400),
      ),
      c => respond(c, reorderBucket(db, Number(c.req.param("id")), c.req.valid("json").position), () => c.json({}, 200)),
    )

    .put("/api/buckets/:id{[0-9]+}/allowlist", jsonOf(parseAllowlist), c =>
      respond(c, saveAllowlist(db, Number(c.req.param("id")), c.req.valid("json").patterns), () => c.json({}, 200)),
    )

    .post("/api/buckets/:id{[0-9]+}/allowlist/review", jsonOf(parseAllowlist), c =>
      respond(c, proposals.review(Number(c.req.param("id")), c.req.valid("json").patterns), () => c.json({}, 200)),
    )

    .post("/api/buckets/:id{[0-9]+}/allowlist/proposal", c => respond(c, proposals.proposeAgain(Number(c.req.param("id"))), () => c.json({}, 202)))

    .delete("/api/buckets/:id{[0-9]+}", c => respond(c, deleteBucket(db, Number(c.req.param("id"))), () => c.body(null, 204)))

    .put(
      "/api/work-items/:id{[0-9]+}/placement",
      validator("json", ({ bucketId } = {}, c) =>
        Number.isInteger(bucketId) ? { bucketId: bucketId as number } : c.json({ error: "Choose a Bucket." }, 400),
      ),
      async c => {
        const moved = await dealWith(c, id => enter(id, c.req.valid("json").bucketId));
        return respond(c, moved, r => c.json({ runId: r.runId }, 200));
      },
    )

    .post("/api/work-items/:id{[0-9]+}/retry", async c => respond(c, await dealWith(c, runs.retry), r => c.json({ runId: r.runId }, 201)))

    .post("/api/work-items/:id{[0-9]+}/stop", async c => {
      const stopped = await dealWith(c, runs.stop);
      if (stopped.ok) notifications.stopping(stopped.runId);
      return respond(c, stopped, r => c.json({ runId: r.runId }, 202));
    })

    .post("/api/work-items/:id{[0-9]+}/nudges", jsonOf(parseNudge), c =>
      respond(c, runs.nudge(Number(c.req.param("id")), c.req.valid("json").text, c.req.valid("json").timing), r => c.json(r.nudge, 201)),
    )

    .post("/api/work-items/:id{[0-9]+}/nudges/:nudgeId{[0-9]+}/withdraw", c =>
      respond(c, runs.withdrawNudge(Number(c.req.param("id")), Number(c.req.param("nudgeId"))), r => c.json(r.nudge, 200)),
    )

    .get("/api/work-items/:id{[0-9]+}/changes", async c =>
      respond(c, await readChanges(db, Number(c.req.param("id"))), ({ files, diff }) => c.json({ files, diff }, 200)),
    )

    .post("/api/work-items/:id{[0-9]+}/changes/discard", async c => respond(c, await discard(db, Number(c.req.param("id"))), () => c.json({}, 200)))

    .post("/api/work-items/:id{[0-9]+}/changes/commit", async c => respond(c, await commitWip(db, Number(c.req.param("id"))), () => c.json({}, 200)))

    .post("/api/work-items/:id{[0-9]+}/clean-up", jsonOf(parseConfirmedLosses), async c =>
      respond(c, await dealWith(c, id => cleanUp(db, id, c.req.valid("json"))), () => c.json({}, 200)),
    )

    .get("/api/work-items/:id{[0-9]+}/clean-up", async c =>
      respond(c, await cleanUpLosses(db, Number(c.req.param("id"))), ({ branch, checkout, uncommittedFiles, unpushedCommits }) =>
        c.json({ branch, checkout, uncommittedFiles, unpushedCommits }, 200),
      ),
    )

    .get("/api/work-items/:id{[0-9]+}/runs", c => {
      const found = listRuns(db, Number(c.req.param("id")));
      return found ? c.json(found, 200) : c.json({ error: "That Work Item isn't on the board." }, 404);
    })

    .get("/api/work-items/:id{[0-9]+}/children", async c =>
      respond(c, await listChildren(db, trackers, Number(c.req.param("id"))), ({ children, summary }) => c.json({ children, summary }, 200)),
    )

    .get("/api/work-items/:id{[0-9]+}/states", async c =>
      respond(c, await listStates(db, trackers, Number(c.req.param("id"))), ({ states }) => c.json({ states }, 200)),
    )

    .put(
      "/api/work-items/:id{[0-9]+}/state",
      validator("json", (body, c) =>
        typeof body?.state === "string" ? { state: body.state as string } : c.json({ error: "Choose a State." }, 400),
      ),
      async c =>
        respond(c, await setState(db, trackers, Number(c.req.param("id")), c.req.valid("json").state), ({ state, leftBacklog }) =>
          c.json({ state, leftBacklog }, 200),
        ),
    )

    .get("/api/runs/:id{[0-9]+}", c => {
      const run = readRun(db, Number(c.req.param("id")));
      return run ? c.json(run, 200) : c.json({ error: RUN_NOT_FOUND }, 404);
    })

    .post("/api/runs/:id{[0-9]+}/dismiss", c => {
      const dismissed = dismissRun(db, Number(c.req.param("id")));
      if (dismissed.ok) notifications.clear({ workItemId: dismissed.workItemId });
      return respond(c, dismissed, () => c.json({}, 200));
    })

    .post("/api/approvals/:id{[0-9]+}", jsonOf(parseAnswer), c => {
      return settle(c, approvals.answer(Number(c.req.param("id")), c.req.valid("json").decision));
    })

    .post(
      "/api/questions/:id{[0-9]+}/answer",
      // The answers are checked against the Question they answer.
      jsonOf(body => ({ answers: (body as { answers?: unknown } | null)?.answers })),
      c => settle(c, approvals.answerQuestion(Number(c.req.param("id")), c.req.valid("json").answers)),
    )

    .post("/api/questions/:id{[0-9]+}/skip", jsonOf(parseSkip), c =>
      settle(c, approvals.skipQuestion(Number(c.req.param("id")), c.req.valid("json").note)),
    )

    .get("/api/push/key", c => c.json({ publicKey: push.publicKey }, 200))

    .post("/api/push/subscriptions", jsonOf(parseSubscription), c => {
      notifications.subscribe(c.req.valid("json"));
      return c.json({}, 201);
    })

    .get("/api/events", c =>
      streamSSE(c, async stream => {
        const unsubscribe = events.subscribe(e => void stream.writeSSE({ event: e.type, data: JSON.stringify(e.data) }));
        const closed = new Promise<void>(resolve => stream.onAbort(resolve));
        // A comment line flushes headers straight away, so clients know they're connected.
        await stream.write(": connected\n\n");
        while (!stream.aborted) await Promise.race([closed, stream.sleep(15_000).then(() => stream.write(": ping\n\n"))]);
        unsubscribe();
      }),
    );
}

/**
 * What each Tracker's connection is checked against (ADO's organization, or GitHub's first repository), and why it can't
 * be checked while it's off.
 */
const CONNECTION_SCOPES: Record<Tracker, { of: (settings: Settings) => string | undefined; missing: string }> = {
  ado: { of: s => s.organization, missing: NO_ORGANIZATION },
  github: { of: s => s.repositories[0], missing: NO_REPOSITORY },
};

/** What the Tracker's connection is checked against; null while it's off. */
const connectionScope = (settings: Settings, tracker: Tracker): string | null => CONNECTION_SCOPES[tracker].of(settings) || null;
