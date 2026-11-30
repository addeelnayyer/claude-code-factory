import { createApprovalServer, PERMISSION_TOOL, SERVER_NAME } from "./approval-mcp.ts";
import { ClaudeRunError, type ClaudeEvent, type ClaudeRunner, type RunSpec, type UserMessage } from "./runner.ts";
import { claudeEnv, stderrTail, streamJson } from "./stream-json.ts";

/**
 * Runs the Claude Code CLI headless: `claude -p --input-format stream-json --output-format stream-json`, with the Prompt,
 * then each of the Run's user messages, as stream-json user lines on stdin, which closes once the Run's input ends. A
 * `now` message first interrupts the turn under way, since Claude doesn't honour its `priority` alone. Tool calls
 * outside the Allowlist go to `spec.askPermission`, through a local MCP server's permission prompt tool. Stopping sends
 * SIGINT, then SIGTERM if Claude is still running `stopTimeoutMs` later.
 */
export function createCliClaudeRunner({ command = ["claude"], stopTimeoutMs = 10_000 }: { command?: string[]; stopTimeoutMs?: number } = {}): ClaudeRunner {
  const approvalServer = createApprovalServer();
  return {
    async *run(spec: RunSpec, { signal }: { signal?: AbortSignal } = {}): AsyncGenerator<ClaudeEvent> {
      const mcp = approvalServer.open(spec.askPermission);
      const mcpConfig = JSON.stringify({ mcpServers: { [SERVER_NAME]: { type: "http", url: mcp.url } } });
      const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--append-system-prompt", spec.systemPrompt];
      args.push("--mcp-config", mcpConfig, "--permission-prompt-tool", PERMISSION_TOOL);
      // One argument per pattern, since patterns may hold spaces and commas.
      if (spec.allowedTools.length) args.push("--allowedTools", ...spec.allowedTools);
      if (spec.onlyTools) args.push("--strict-mcp-config", "--tools", ...spec.onlyTools);
      if (spec.model) args.push("--model", spec.model);
      if (spec.effort) args.push("--effort", spec.effort);
      if (spec.jsonSchema) args.push("--json-schema", JSON.stringify(spec.jsonSchema));
      if (spec.resumeSessionId) args.push("--resume", spec.resumeSessionId);
      const env = claudeEnv();
      // The permission prompt tool answers only when the user does, which may be hours later.
      env.MCP_TOOL_TIMEOUT ??= String(24 * 60 * 60 * 1000);

      let proc;
      try {
        proc = Bun.spawn([...command, ...args], { cwd: spec.cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      } catch (e) {
        mcp.close();
        throw new ClaudeRunError(`Couldn't start Claude Code (${command[0]}): ${(e as Error).message}`);
      }
      const stderr = new Response(proc.stderr).text();
      const input = spec.input?.[Symbol.asyncIterator]();
      const write = async (...lines: object[]) => {
        proc.stdin.write(lines.map(line => JSON.stringify(line) + "\n").join(""));
        await proc.stdin.flush();
      };
      const feed = async () => {
        await write(userLine(spec.prompt));
        let interrupts = 0;
        if (input) {
          for (let next = await input.next(); !next.done; next = await input.next()) {
            const { text, timing } = next.value;
            const line = userLine(text, timing);
            if (timing === "next") await write(line);
            else await write({ type: "control_request", request_id: `interrupt-${++interrupts}`, request: { subtype: "interrupt" } }, line);
          }
        }
        await proc.stdin.end();
      };
      // Claude may exit before hearing everything; then there's no one left to tell.
      const fed = feed().catch(() => {});
      let terminate: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        proc.kill("SIGINT");
        terminate = setTimeout(() => proc.kill("SIGTERM"), stopTimeoutMs);
      };
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
      try {
        for await (const event of streamJson(proc.stdout)) {
          if (event.type !== "control_response") yield event; // Claude's answer to an interrupt is the runner's own business
        }

        const code = await proc.exited;
        if (code !== 0 && !signal?.aborted) {
          const detail = stderrTail(await stderr);
          throw new ClaudeRunError(`Claude exited with code ${code}${detail ? `: ${detail}` : "."}`);
        }
      } finally {
        clearTimeout(terminate);
        signal?.removeEventListener("abort", stop);
        if (proc.exitCode === null) proc.kill(); // the Run was abandoned mid-stream
        await input?.return?.();
        await fed;
        mcp.close();
      }
    },
  };
}

/** The stream-json line Claude hears `text` from the user on, as the Agent SDK writes it. */
const userLine = (text: string, priority?: UserMessage["timing"]) => ({
  type: "user",
  message: { role: "user", content: text },
  parent_tool_use_id: null,
  session_id: "",
  ...(priority && { priority }),
});
