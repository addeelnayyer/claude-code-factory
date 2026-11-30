import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCliClaudeRunner } from "../src/server/claude/cli-runner.ts";
import { ClaudeRunError, createRunInput, type ClaudeEvent, type RunSpec } from "../src/server/claude/runner.ts";
import { createScratch } from "./support/git-repo.ts";

let scratch: ReturnType<typeof createScratch>;
afterEach(() => scratch?.cleanup());

/**
 * A stand-in `claude` that runs `first` and reports its arguments and working folder as stream-json. It then reads its
 * input line by line, reporting each line it heard and answering it: a user message with a result, a control request
 * with a control response. Once its input
 * closes it runs `then` and reports that it heard the end.
 */
function stubClaude(then = "", { first = "", ...opts }: { first?: string; stopTimeoutMs?: number } = {}) {
  scratch = createScratch();
  const path = join(scratch.root, "claude.ts");
  writeFileSync(
    path,
    `${first}
     console.log("Claude Code starting…"); // not an event
     console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s-1", args: process.argv.slice(2), cwd: process.cwd() }));
     let buffer = "";
     for await (const chunk of Bun.stdin.stream().pipeThrough(new TextDecoderStream())) {
       const lines = (buffer + chunk).split("\\n");
       buffer = lines.pop();
       for (const line of lines) {
         const heard = JSON.parse(line);
         console.log(JSON.stringify({ type: "heard", line: heard }));
         if (heard.type === "user") console.log(JSON.stringify({ type: "result", subtype: "success", result: "ok" }));
         if (heard.type === "control_request") {
           console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: heard.request_id } }));
         }
       }
     }
     ${then}
     process.stdout.write(JSON.stringify({ type: "eof", unread: buffer })); // no trailing newline`,
  );
  return createCliClaudeRunner({ command: ["bun", path], ...opts });
}

/** What the stand-in heard on its input, in order. */
const heard = (events: ClaudeEvent[]) => events.filter(e => e.type === "heard").map(e => e.line);

/** The stream-json user message Claude hears for `text`. */
const userLine = (text: string, priority?: string) => ({
  type: "user",
  message: { role: "user", content: text },
  parent_tool_use_id: null,
  session_id: "",
  ...(priority && { priority }),
});

const spec = (overrides: Partial<RunSpec> = {}): RunSpec => ({
  cwd: scratch.dir("worktree"),
  prompt: "-Implement https://x/1.",
  systemPrompt: "Artifacts go in /a.",
  resumeSessionId: null,
  allowedTools: ["Read", "Bash(git diff:*)"],
  askPermission: () => Promise.resolve({ behavior: "allow" }),
  ...overrides,
});

async function collect(events: AsyncIterable<ClaudeEvent>) {
  const all: ClaudeEvent[] = [];
  for await (const e of events) all.push(e);
  return all;
}

test("runs claude -p with stream-json in the worktree, with the Prompt as its only input, and yields each event", async () => {
  const runner = stubClaude();
  const events = await collect(runner.run(spec()));

  expect(events.map(e => e.type)).toEqual(["system", "heard", "result", "eof"]);
  const { args, cwd } = events[0] as unknown as { args: string[]; cwd: string };
  const config = args[args.indexOf("--mcp-config") + 1]!;
  expect(args).toEqual([
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--append-system-prompt", "Artifacts go in /a.",
    "--mcp-config", config, "--permission-prompt-tool", "mcp__claude-code-factory__approve",
    "--allowedTools", "Read", "Bash(git diff:*)",
  ]);
  expect(JSON.parse(config)).toEqual({ mcpServers: { "claude-code-factory": { type: "http", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\//) } } });
  expect(cwd).toEndWith("/worktree");
  expect(heard(events)).toEqual([userLine("-Implement https://x/1.")]);
  expect(events.at(-1)).toEqual({ type: "eof", unread: "" });
});

describe("The Run's input", () => {
  test("stays open after a result while the input is open, so Claude hears each message, and closes when it ends", async () => {
    const runner = stubClaude();
    const input = createRunInput();
    const events: ClaudeEvent[] = [];
    let results = 0;
    for await (const e of runner.run(spec({ input: input.messages }))) {
      events.push(e);
      if (e.type !== "result") continue;
      results++; // Claude waits on its open input until it hears more
      if (results === 1) input.send({ text: "Use the v2 endpoint.", timing: "next" });
      if (results === 2) input.send({ text: "Stop, wrong module.", timing: "now" });
      if (results === 3) input.end();
    }

    expect(heard(events)).toEqual([
      userLine("-Implement https://x/1."),
      userLine("Use the v2 endpoint.", "next"),
      { type: "control_request", request_id: "interrupt-1", request: { subtype: "interrupt" } },
      userLine("Stop, wrong module.", "now"),
    ]);
    // The runner keeps Claude's answers to its control requests to itself.
    expect(events.map(e => e.type)).toEqual(["system", "heard", "result", "heard", "result", "heard", "heard", "result", "eof"]);
  });

  test("hears messages sent before Claude started, in order", async () => {
    const input = createRunInput();
    input.send({ text: "One.", timing: "next" });
    input.send({ text: "Two.", timing: "next" });
    input.end();
    const events = await collect(stubClaude().run(spec({ input: input.messages })));
    expect(heard(events)).toEqual([userLine("-Implement https://x/1."), userLine("One.", "next"), userLine("Two.", "next")]);
  });
});

test("resumes the given session", async () => {
  const runner = stubClaude();
  const [init] = await collect(runner.run(spec({ resumeSessionId: "s-0" })));
  expect((init as unknown as { args: string[] }).args.slice(-2)).toEqual(["--resume", "s-0"]);
});

test("uses the given model and effort", async () => {
  const runner = stubClaude();
  const [init] = await collect(runner.run(spec({ model: "opus", effort: "high", resumeSessionId: "s-0" })));
  expect((init as unknown as { args: string[] }).args.slice(-6)).toEqual(["--model", "opus", "--effort", "high", "--resume", "s-0"]);
});

test("throws ClaudeRunError with the end of stderr when Claude exits unsuccessfully", async () => {
  const runner = stubClaude(`console.error("Invalid API key"); process.exit(3);`);
  const error = await collect(runner.run(spec())).catch(e => e);
  expect(error).toBeInstanceOf(ClaudeRunError);
  expect(error.message).toBe("Claude exited with code 3: Invalid API key");
});

test("throws ClaudeRunError when Claude can't be started", async () => {
  scratch = createScratch();
  const runner = createCliClaudeRunner({ command: [join(scratch.root, "no-such-claude")] });
  const error = await collect(runner.run(spec())).catch(e => e);
  expect(error).toBeInstanceOf(ClaudeRunError);
  expect(error.message).toStartWith("Couldn't start Claude Code");
});

test("limits Claude to the given tools and the orchestrator's own MCP server, when asked", async () => {
  const runner = stubClaude();
  const [limited] = await collect(runner.run(spec({ onlyTools: ["Read", "Grep"] })));
  const args = (limited as unknown as { args: string[] }).args;
  expect(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 3)).toEqual(["--tools", "Read", "Grep"]);
  expect(args).toContain("--strict-mcp-config");

  const [open] = await collect(stubClaude().run(spec()));
  expect((open as unknown as { args: string[] }).args).not.toContain("--tools");
  expect((open as unknown as { args: string[] }).args).not.toContain("--strict-mcp-config");
});

test("asks for a result matching the given JSON schema", async () => {
  const schema = { type: "object", properties: { spec: { type: "array" } }, required: ["spec"] };
  const [init] = await collect(stubClaude().run(spec({ jsonSchema: schema })));
  const args = (init as unknown as { args: string[] }).args;
  expect(JSON.parse(args[args.indexOf("--json-schema") + 1]!)).toEqual(schema);

  const [plain] = await collect(stubClaude().run(spec()));
  expect((plain as unknown as { args: string[] }).args).not.toContain("--json-schema");
});

test("passes no --allowedTools for an empty Allowlist", async () => {
  const runner = stubClaude();
  const [init] = await collect(runner.run(spec({ allowedTools: [] })));
  expect((init as unknown as { args: string[] }).args).not.toContain("--allowedTools");
});

test("Claude's permission prompt tool, on the MCP server it's given, asks the orchestrator and passes on the answer, with any input it supplies", async () => {
  // Speaks MCP's Streamable HTTP transport, as Claude Code does, and reports what it heard.
  const runner = stubClaude(`
    const args = process.argv.slice(2);
    const [[server, { url }]] = Object.entries(JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers);
    const tool = args[args.indexOf("--permission-prompt-tool") + 1];
    const send = (message) => fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    // A reply is JSON, or an event stream carrying it.
    const call = async (id, method, params) => {
      const res = await send({ id, method, params });
      const kind = res.headers.get("content-type");
      const body = await res.text();
      calls.push({ method, kind: kind.split(";")[0] });
      return JSON.parse(kind.startsWith("text/event-stream") ? /^data: (.*)$/m.exec(body)[1] : body).result;
    };
    const calls = [];
    const init = await call(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stub", version: "1" } });
    const initialized = (await send({ method: "notifications/initialized" })).status;
    const tools = (await call(2, "tools/list", {})).tools.map(t => t.name);
    const answers = [];
    for (const command of ["git push", "rm -rf build", "ls"]) {
      const result = await call(3, "tools/call", { name: tool.split("__").at(-1), arguments: { tool_name: "Bash", input: { command }, tool_use_id: "t-1" } });
      answers.push(JSON.parse(result.content[0].text));
    }
    console.log(JSON.stringify({ type: "probe", server, tool, version: init.protocolVersion, initialized, tools, answers, calls }));
  `);
  const asked: unknown[] = [];
  const events = await collect(
    runner.run(
      spec({
        askPermission: async request => {
          asked.push(request);
          await Bun.sleep(20); // the user takes a moment
          if (request.input.command === "ls") return { behavior: "allow", updatedInput: { command: "ls -la" } }; // the orchestrator's own input
          return request.input.command === "git push" ? { behavior: "allow" } : { behavior: "deny", message: "No." };
        },
      }),
    ),
  );

  expect(events.find(e => e.type === "probe")).toEqual({
    type: "probe",
    server: "claude-code-factory",
    tool: "mcp__claude-code-factory__approve",
    version: "2025-06-18",
    initialized: 202,
    tools: ["approve"],
    answers: [
      { behavior: "allow", updatedInput: { command: "git push" } },
      { behavior: "deny", message: "No." },
      { behavior: "allow", updatedInput: { command: "ls -la" } },
    ],
    // Tool calls stream, so Claude hears from the server while the user decides.
    calls: [
      { method: "initialize", kind: "application/json" },
      { method: "tools/list", kind: "application/json" },
      { method: "tools/call", kind: "text/event-stream" },
      { method: "tools/call", kind: "text/event-stream" },
      { method: "tools/call", kind: "text/event-stream" },
    ],
  });
  expect(asked).toEqual([
    { toolName: "Bash", input: { command: "git push" } },
    { toolName: "Bash", input: { command: "rm -rf build" } },
    { toolName: "Bash", input: { command: "ls" } },
  ]);
});

describe("Stopping", () => {
  /** Claude that logs each signal it gets to signals.log in its worktree and runs `onSignal`; it waits on its open input. */
  const hangingClaude = (onSignal: string, stopTimeoutMs = 5000) =>
    stubClaude("", {
      first: `for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => {
                require("node:fs").appendFileSync("signals.log", name + "\\n");
                ${onSignal}
              });`,
      stopTimeoutMs,
    });
  const signals = () => readFileSync(join(scratch.root, "worktree", "signals.log"), "utf8").trim().split("\n");

  test("sends SIGINT, and ends the iteration without an error once Claude has exited", async () => {
    const runner = hangingClaude(`setTimeout(() => process.exit(130), 200);`);
    const stop = new AbortController();
    const events: ClaudeEvent[] = [];
    let stoppedAt = 0;
    for await (const e of runner.run(spec({ input: createRunInput().messages }), { signal: stop.signal })) {
      events.push(e);
      if (e.type === "result") {
        stoppedAt = Date.now();
        stop.abort();
      }
    }
    expect(Date.now() - stoppedAt).toBeGreaterThanOrEqual(190); // it waited for the exit
    expect(events.map(e => e.type)).toEqual(["system", "heard", "result"]);
    expect(signals()).toEqual(["SIGINT"]);
  });

  test("sends SIGTERM when Claude is still running after the timeout", async () => {
    const runner = hangingClaude(`if (name === "SIGTERM") process.exit(143);`, 300);
    const stop = new AbortController();
    const events = runner.run(spec({ input: createRunInput().messages }), { signal: stop.signal });
    setTimeout(() => stop.abort(), 500);
    await collect(events);
    expect(signals()).toEqual(["SIGINT", "SIGTERM"]);
  });
});
