import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCliSignInCheck, signInCommand, signInFailure } from "../src/server/claude/sign-in.ts";
import { createScratch } from "./support/git-repo.ts";

let scratch: ReturnType<typeof createScratch>;
afterEach(() => scratch?.cleanup());

/** A stand-in `claude` that runs `script`, with `args` as its arguments. */
function stubClaude(script: string, timeoutMs?: number) {
  scratch = createScratch();
  const path = join(scratch.root, "claude.ts");
  writeFileSync(path, `const args = process.argv.slice(2);\n${script}`);
  return createCliSignInCheck({ command: ["bun", path], timeoutMs });
}

// What Claude Code prints with --output-format json, as it reported each failure in a real Instance.
const result = (fields: object) => `console.log(JSON.stringify({ type: "result", subtype: "success", ...${JSON.stringify(fields)} }))`;

describe("The sign-in check", () => {
  test("is Connected when Claude answers, asked cheaply: on Haiku, with no tools, settings or MCP servers", async () => {
    const check = stubClaude(`
      if (!(args.includes("haiku") && args.includes("--strict-mcp-config") && args[args.indexOf("--tools") + 1] === "")) process.exit(2);
      ${result({ is_error: false, result: "OK" })}`);
    expect(await check.check()).toEqual({ condition: "connected" });
  });

  test("is Signed out when the sign-in expired and couldn't be refreshed", async () => {
    const error = "Failed to authenticate: OAuth session expired and could not be refreshed";
    const check = stubClaude(`${result({ is_error: true, result: error })}; process.exit(1);`);
    expect(await check.check()).toEqual({ condition: "signed-out", error });
  });

  test("is Refused when Claude rejects the sign-in", async () => {
    const error = "Failed to authenticate. API Error: 401 OAuth access token is invalid.";
    const check = stubClaude(`${result({ is_error: true, result: error })}; process.exit(1);`);
    expect(await check.check()).toEqual({ condition: "refused", error });
  });

  test("is Refused, with the end of stderr, when Claude exits without a result", async () => {
    const check = stubClaude(`console.error("getaddrinfo ENOTFOUND api.anthropic.com"); process.exit(1);`);
    expect(await check.check()).toEqual({ condition: "refused", error: "getaddrinfo ENOTFOUND api.anthropic.com" });
  });

  test("is Refused when Claude takes too long to answer", async () => {
    const check = stubClaude("await Bun.sleep(5000);", 100);
    expect(await check.check()).toEqual({ condition: "refused", error: "Claude Code took too long to answer." });
  });

  test("is Refused when Claude Code can't be started", async () => {
    const check = createCliSignInCheck({ command: ["/no/such/claude"] });
    expect(await check.check()).toMatchObject({ condition: "refused", error: expect.stringContaining("Couldn't start Claude Code") });
  });
});

describe("A Run's failure", () => {
  test.each([
    ["Not logged in · Please run /login", "signed-out"],
    ["Failed to authenticate: OAuth session expired and could not be refreshed", "signed-out"],
    ["Failed to authenticate. API Error: 401 OAuth access token is invalid.", "refused"],
    ["Invalid API key · Fix external API key", "refused"],
    ["Claude stopped with error_max_turns.", null],
    ["origin has no commit abc on feature/7. Push it, then Retry.", null],
  ])("%p is about signing in: %p", (text, condition) => {
    expect(signInFailure(text)).toBe(condition as ReturnType<typeof signInFailure>);
  });
});

describe("The command that signs in again", () => {
  test("names the Instance's own config folder when it has one", () => {
    const saved = process.env.CLAUDE_CONFIG_DIR;
    try {
      delete process.env.CLAUDE_CONFIG_DIR;
      expect(signInCommand()).toBe("claude auth login");
      process.env.CLAUDE_CONFIG_DIR = "/Users/someone/.claude-work";
      expect(signInCommand()).toBe("CLAUDE_CONFIG_DIR=~/.claude-work claude auth login");
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved;
    }
  });
});
