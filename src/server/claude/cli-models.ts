import { tmpdir } from "node:os";
import { EFFORTS } from "../board.ts";
import { ModelListError, type ClaudeModel, type ModelSource } from "./models.ts";
import { claudeEnv, stderrTail, streamJson } from "./stream-json.ts";

/** A model as Claude Code's `initialize` answer describes it. */
type OfferedModel = { value: string; displayName: string; description: string; supportsEffort?: boolean; supportedEffortLevels?: string[] };

/**
 * Lists Claude Code's models the way its own model picker does: starts `claude -p` with stream-json in and out, sends
 * an `initialize` control request, and reads the models from the answer, then stops Claude. It runs in a temp folder
 * with no MCP servers, as nothing there matters to the list, and gives up after `timeoutMs`.
 */
export function createCliModelSource({ command = ["claude"], timeoutMs = 60_000 }: { command?: string[]; timeoutMs?: number } = {}): ModelSource {
  return {
    async listModels() {
      const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config"];
      let proc;
      try {
        proc = Bun.spawn([...command, ...args], { cwd: tmpdir(), env: claudeEnv(), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      } catch (e) {
        throw new ModelListError(`Couldn't start Claude Code (${command[0]}): ${(e as Error).message}`);
      }
      const requestId = crypto.randomUUID();
      proc.stdin.write(`${JSON.stringify({ type: "control_request", request_id: requestId, request: { subtype: "initialize" } })}\n`);
      proc.stdin.flush();
      const stderr = new Response(proc.stderr).text();
      const timer = setTimeout(() => proc.kill(), timeoutMs);
      try {
        const answer = await answerTo(requestId, proc.stdout);
        if (answer) {
          if (answer.subtype !== "success") throw new ModelListError(String(answer.error ?? "Claude Code couldn't initialize."));
          const models = (answer.response as { models?: OfferedModel[] } | undefined)?.models;
          if (!Array.isArray(models)) throw new ModelListError("Claude Code's answer had no models in it.");
          return models.map(toModel);
        }
        const code = await proc.exited;
        if (proc.signalCode) throw new ModelListError("Claude Code took too long to list its models.");
        const detail = stderrTail(await stderr);
        throw new ModelListError(`Claude Code exited with code ${code} without listing its models${detail ? `: ${detail}` : "."}`);
      } finally {
        clearTimeout(timer);
        if (proc.exitCode === null) proc.kill();
      }
    },
  };
}

/** The `control_response` to the request, or null if Claude's output ends without one. */
async function answerTo(requestId: string, stdout: ReadableStream<Uint8Array>): Promise<Record<string, unknown> | null> {
  for await (const event of streamJson(stdout)) {
    const response = event.type === "control_response" ? (event.response as Record<string, unknown> | undefined) : undefined;
    if (response?.request_id === requestId) return response;
  }
  return null;
}

/** Claude Code's `default` is no model, so Runs get no `--model`; efforts the board doesn't know are left out. */
const toModel = ({ value, displayName, description, supportsEffort, supportedEffortLevels }: OfferedModel): ClaudeModel => ({
  value: value === "default" ? null : value,
  displayName,
  description,
  efforts: supportsEffort ? EFFORTS.filter(e => supportedEffortLevels?.includes(e)) : [],
});
