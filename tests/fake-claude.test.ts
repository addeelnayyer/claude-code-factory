// The scripted Claude the board's tests drive: a held Run hears what it's told after the Prompt, and stays open
// across several results until its input ends.
import { expect, test } from "bun:test";
import { createRunInput, type ClaudeEvent, type RunSpec } from "../src/server/claude/runner.ts";
import { FakeClaudeRunner } from "./support/fake-claude.ts";

const spec = (overrides: Partial<RunSpec> = {}): RunSpec => ({
  cwd: "/w",
  prompt: "Implement it.",
  systemPrompt: "",
  resumeSessionId: null,
  allowedTools: [],
  askPermission: () => Promise.resolve({ behavior: "allow" }),
  ...overrides,
});

test("a held Run hears messages after the Prompt, in order, and stays open across results until it exits", async () => {
  const claude = new FakeClaudeRunner();
  claude.hold();
  const input = createRunInput();
  const events: ClaudeEvent[] = [];
  const reading = (async () => {
    for await (const e of claude.run(spec({ input: input.messages }))) events.push(e);
  })();
  const run = await claude.nextRun();

  run.reply({ result: "First." });
  input.send({ text: "Use v2.", timing: "next" });
  expect(await run.nextMessage()).toEqual({ text: "Use v2.", timing: "next" });
  run.reply({ result: "Second." });
  input.send({ text: "Stop that.", timing: "now" });
  expect(await run.nextMessage()).toEqual({ text: "Stop that.", timing: "now" });
  run.reply({ result: "Third." });
  input.end();
  await run.inputEnded;
  run.exit();
  await reading;

  expect(run.messages).toEqual([
    { text: "Use v2.", timing: "next" },
    { text: "Stop that.", timing: "now" },
  ]);
  const results = events.filter(e => e.type === "result");
  expect(results.map(e => e.result)).toEqual(["First.", "Second.", "Third."]);
  expect(new Set(results.map(e => e.session_id)).size).toBe(1); // one session across its turns
});

test("waiting for a message Claude never hears times out", async () => {
  const claude = new FakeClaudeRunner();
  claude.hold();
  void claude.run(spec({ input: createRunInput().messages }));
  const run = await claude.nextRun();
  await expect(run.nextMessage(30)).rejects.toThrow("Claude heard nothing within 30ms");
});
