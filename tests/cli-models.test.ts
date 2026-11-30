import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCliModelSource } from "../src/server/claude/cli-models.ts";
import { ModelListError } from "../src/server/claude/models.ts";
import { createScratch } from "./support/git-repo.ts";

let scratch: ReturnType<typeof createScratch>;
afterEach(() => scratch?.cleanup());

/**
 * A stand-in `claude` that reads one line from stdin and runs `answer`, with `request` as the parsed line and `args`
 * as its arguments; it then waits on stdin, as the real one does, until it's killed or stdin closes.
 */
function stubClaude(answer: string) {
  scratch = createScratch();
  const path = join(scratch.root, "claude.ts");
  writeFileSync(
    path,
    `const args = process.argv.slice(2);
     const reader = Bun.stdin.stream().pipeThrough(new TextDecoderStream()).getReader();
     let buffer = "";
     while (!buffer.includes("\\n")) { const c = await reader.read(); if (c.done) break; buffer += c.value; }
     const request = JSON.parse(buffer.split("\\n")[0]);
     const reply = (response) => console.log(JSON.stringify({ type: "control_response", response }));
     console.log(JSON.stringify({ type: "system", subtype: "hook_started" })); // not the answer
     ${answer}
     while (!(await reader.read()).done) {}`,
  );
  return createCliModelSource({ command: ["bun", path] });
}

const opus = { value: "opus", displayName: "Opus 5.5", description: "Best for everyday, complex tasks", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] };

test("asks Claude Code to initialize over stream-json and lists the models it offers, with its default as no model", async () => {
  const source = stubClaude(`
    reply({ subtype: "success", request_id: request.request_id, response: { args, request, models: [
      { value: "default", displayName: "Default (recommended)", description: "Opus 5.5", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
      ${JSON.stringify(opus)},
      { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5", description: "Fastest", supportsThinkingOff: true },
      { value: "odd", displayName: "Odd", description: "", supportsEffort: true, supportedEffortLevels: ["high", "turbo"] },
    ] } });`);

  expect(await source.listModels()).toEqual([
    { value: null, displayName: "Default (recommended)", description: "Opus 5.5", efforts: ["low", "high"] },
    { value: "opus", displayName: "Opus 5.5", description: "Best for everyday, complex tasks", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5", description: "Fastest", efforts: [] },
    { value: "odd", displayName: "Odd", description: "", efforts: ["high"] }, // an effort the board doesn't know is left out
  ]);
});

test("starts Claude Code headless with stream-json in and out, and sends one initialize request", async () => {
  const source = stubClaude(`
    await Bun.write(import.meta.dir + "/seen.json", JSON.stringify({ args, request }));
    reply({ subtype: "success", request_id: request.request_id, response: { models: [] } });`);

  expect(await source.listModels()).toEqual([]);
  const seen = JSON.parse(readFileSync(join(scratch.root, "seen.json"), "utf8"));
  expect(seen.args).toEqual(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config"]);
  expect(seen.request).toEqual({ type: "control_request", request_id: expect.any(String), request: { subtype: "initialize" } });
});

test("fails with Claude Code's error when it refuses to initialize", async () => {
  const source = stubClaude(`reply({ subtype: "error", request_id: request.request_id, error: "Not logged in" });`);

  const error = await source.listModels().catch(e => e);

  expect(error).toBeInstanceOf(ModelListError);
  expect(error.message).toBe("Not logged in");
});

test("fails with what Claude Code printed when it exits without answering", async () => {
  const source = stubClaude(`console.error("Invalid API key · Please run /login"); process.exit(1);`);

  const error = await source.listModels().catch(e => e);

  expect(error).toBeInstanceOf(ModelListError);
  expect(error.message).toBe("Claude Code exited with code 1 without listing its models: Invalid API key · Please run /login");
});

test("fails when Claude Code can't be started", async () => {
  const error = await createCliModelSource({ command: ["/no/such/claude"] }).listModels().catch(e => e);

  expect(error).toBeInstanceOf(ModelListError);
  expect(error.message).toStartWith("Couldn't start Claude Code (/no/such/claude):");
});

test("gives up when Claude Code doesn't answer in time", async () => {
  scratch = createScratch();
  const path = join(scratch.root, "claude.ts");
  writeFileSync(path, `const reader = Bun.stdin.stream().getReader(); while (!(await reader.read()).done) {}`);

  const error = await createCliModelSource({ command: ["bun", path], timeoutMs: 200 }).listModels().catch(e => e);

  expect(error).toBeInstanceOf(ModelListError);
  expect(error.message).toBe("Claude Code took too long to list its models.");
});
