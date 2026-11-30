import {
  ClaudeRunError,
  type ClaudeEvent,
  type ClaudeRunner,
  type PermissionDecision,
  type RunSpec,
  type UserMessage,
} from "../../src/server/claude/runner.ts";

/** A Run the test drives: it sees what Claude was asked, and decides what Claude says and how it exits. */
export type FakeRun = {
  spec: RunSpec;
  emit(...events: ClaudeEvent[]): void;
  /** Claude asks to use a tool that isn't on its Allowlist, and gets the orchestrator's answer. */
  ask(toolName: string, input: Record<string, unknown>): Promise<PermissionDecision>;
  /** Claude starts conversation `sessionId`, without a result yet. */
  begin(sessionId: string): void;
  /** Claude exits; with an `error`, unsuccessfully. */
  exit(error?: string): void;
  /** Claude reports where the user stands against their plan's limits, as a `rate_limit_event` carrying `info`. */
  reportUsageLimit(info: Record<string, unknown>): void;
  /** Says `text` in Claude message `id`, which used `usage` (Claude repeats a message's id and usage for each content block). */
  say(id: string, text: string, usage?: ClaudeUsage): void;
  /** Claude calls tool `name` as call `id`; the call is under way until Claude reports what it returned. */
  call(id: string, name: string, input?: Record<string, unknown>): void;
  /** Call `id` returns `content`. */
  returned(id: string, content?: string): void;
  /**
   * Starts a turn of the session, says something, and reports success with `result`, with `cost` as the running total
   * of the turns so far and `usage` as this turn's totals; `structuredOutput` is what a Run given a JSON schema returns
   * as its structured result. Claude then waits for more input, as it does until its input ends.
   */
  reply(opts?: ReplyOptions): void;
  /** Replies, then exits. */
  succeed(opts?: ReplyOptions): void;
  /** What Claude heard after the Prompt, in order. */
  messages: UserMessage[];
  /** The next message Claude hears after those already taken, waiting up to `timeoutMs`. */
  nextMessage(timeoutMs?: number): Promise<UserMessage>;
  /** Resolves when the orchestrator ends Claude's input. Claude keeps running until the test calls `exit`. */
  inputEnded: Promise<void>;
  /** Resolves when the orchestrator asks Claude to stop. Claude keeps running until the test calls `exit`. */
  stopRequested: Promise<void>;
};

type ReplyOptions = { sessionId?: string; result?: string; cost?: number; usage?: ClaudeUsage; structuredOutput?: unknown };

/** Token counts as Claude reports them on a message or a result. */
export type ClaudeUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

/**
 * Scripted Claude. By default every Run succeeds straight away in a new session; after `hold()`, Runs wait for the
 * test to take them with `nextRun()` and drive them, and a held Run stays open across as many results as the test
 * reports, until it exits.
 */
export class FakeClaudeRunner implements ClaudeRunner {
  readonly specs: RunSpec[] = [];
  /** Runs whose Claude hasn't exited yet, held or not. */
  live = 0;
  private holding = false;
  private sessions = 0;
  private started: FakeRun[] = [];
  private waiters: ((run: FakeRun) => void)[] = [];

  hold() {
    this.holding = true;
  }


  /** The next Run to start (or the oldest one not yet taken), waiting up to `timeoutMs`. */
  nextRun(timeoutMs = 10_000): Promise<FakeRun> {
    const run = this.started.shift();
    if (run) return Promise.resolve(run);
    return new Promise((resolve, reject) => {
      const waiter = (r: FakeRun) => {
        clearTimeout(timer);
        resolve(r);
      };
      // A waiter that timed out leaves, so the next Run goes to whoever waits next.
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== waiter);
        reject(new Error(`no Run started within ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  run(spec: RunSpec, { signal }: { signal?: AbortSignal } = {}): AsyncIterable<ClaudeEvent> {
    this.specs.push(spec);
    const queue: ({ event: ClaudeEvent } | { exit: string | null })[] = [];
    let wake: (() => void) | null = null;
    const push = (item: (typeof queue)[number]) => {
      queue.push(item);
      wake?.();
    };
    let session: string | undefined;
    let taken = 0;
    const heard: (() => void)[] = [];
    const messages: UserMessage[] = [];
    const inputEnded = (async () => {
      for await (const message of spec.input ?? []) {
        messages.push(message);
        heard.shift()?.();
      }
    })();
    const run: FakeRun = {
      spec,
      emit: (...events) => events.forEach(event => push({ event })),
      ask: (toolName, input) => spec.askPermission({ toolName, input }),
      begin: sessionId => run.emit({ type: "system", subtype: "init", session_id: sessionId, model: "claude-test" }),
      exit: error => push({ exit: error ?? null }),
      reportUsageLimit: info => run.emit({ type: "rate_limit_event", rate_limit_info: info }),
      say: (id, text, usage) => run.emit({ type: "assistant", message: { id, content: [{ type: "text", text }], ...(usage && { usage }) } }),
      call: (id, name, input = {}) =>
        run.emit({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null }),
      returned: (id, content = "ok") =>
        run.emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] }, parent_tool_use_id: null }),
      reply: ({ sessionId = (session ??= `session-${++this.sessions}`), result = "Done.", cost = 0.01, usage, structuredOutput } = {}) => {
        run.begin(sessionId);
        run.emit(
          { type: "assistant", message: { content: [{ type: "text", text: "Working on it." }] }, session_id: sessionId },
          {
            type: "result",
            subtype: "success",
            is_error: false,
            result,
            total_cost_usd: cost,
            session_id: sessionId,
            ...(usage && { usage }),
            ...(structuredOutput !== undefined && { structured_output: structuredOutput }),
          },
        );
      },
      succeed: opts => {
        run.reply(opts);
        run.exit();
      },
      messages,
      nextMessage: (timeoutMs = 1000) => {
        if (taken < messages.length) return Promise.resolve(messages[taken++]!);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`Claude heard nothing within ${timeoutMs}ms`)), timeoutMs);
          heard.push(() => {
            clearTimeout(timer);
            resolve(messages[taken++]!);
          });
        });
      },
      inputEnded,
      stopRequested: new Promise(resolve => (signal?.aborted ? resolve() : signal?.addEventListener("abort", () => resolve(), { once: true }))),
    };
    if (!this.holding) run.succeed();
    else {
      const waiter = this.waiters.shift();
      if (waiter) waiter(run);
      else this.started.push(run);
    }

    const fake = this;
    fake.live++;
    return {
      async *[Symbol.asyncIterator]() {
        try {
          yield* events();
        } finally {
          fake.live--;
        }
      },
    };

    async function* events(): AsyncGenerator<ClaudeEvent> {
      for (;;) {
        const item = queue.shift();
        if (!item) {
          await new Promise<void>(resolve => (wake = resolve));
          wake = null;
          continue;
        }
        if ("exit" in item) {
          if (item.exit !== null && !signal?.aborted) throw new ClaudeRunError(item.exit); // stopped Claude ends quietly
          return;
        }
        yield item.event;
      }
    }
  }
}
