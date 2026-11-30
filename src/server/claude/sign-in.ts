// The sign-in check: whether this Instance's Claude Code can still sign in to its account. Tests swap it for a scripted fake.
import { tmpdir } from "node:os";
import { claudeEnv, stderrTail } from "./stream-json.ts";

export type SignInOutcome = { condition: "connected" } | { condition: "signed-out" | "refused"; error: string };

export interface SignInCheck {
  /** Whether Claude can sign in now; a check that can't reach Claude answers Refused. It never throws. */
  check(): Promise<SignInOutcome>;
}

/** Claude has no sign-in, or one that expired and couldn't be refreshed. */
const SIGNED_OUT = /not logged in|please run \/login|session expired|could not be refreshed/i;
/** Claude has a sign-in, but its account rejects it. */
const REFUSED = /failed to authenticate|invalid api key|oauth access token|API Error: 40[13]\b/i;

/** Whether Claude's report of a failure says it couldn't sign in, and how; null for any other failure. */
export function signInFailure(text: string): "signed-out" | "refused" | null {
  if (SIGNED_OUT.test(text)) return "signed-out";
  if (REFUSED.test(text)) return "refused";
  return null;
}

/** The command that signs this Instance's Claude Code in again, in its own config folder when it has one. */
export function signInCommand(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return dir ? `CLAUDE_CONFIG_DIR=${dir.replace(/^\/Users\/[^/]+/, "~")} claude auth login` : "claude auth login";
}

/**
 * Asks Claude for one word, the cheapest call that needs a working sign-in: `claude auth status` reports a sign-in
 * whose token expired and can't be refreshed as logged in. It runs on Haiku, with no tools, settings or MCP servers, in
 * a temp folder, and gives up after `timeoutMs`.
 */
export function createCliSignInCheck({ command = ["claude"], timeoutMs = 60_000 }: { command?: string[]; timeoutMs?: number } = {}): SignInCheck {
  return {
    async check() {
      const args = ["-p", "Reply with OK.", "--output-format", "json", "--model", "haiku", "--tools", "", "--strict-mcp-config", "--setting-sources", ""];
      args.push("--system-prompt", "Reply with OK.");
      let proc;
      try {
        proc = Bun.spawn([...command, ...args], { cwd: tmpdir(), env: claudeEnv(), stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
      } catch (e) {
        return { condition: "refused", error: `Couldn't start Claude Code (${command[0]}): ${(e as Error).message}` };
      }
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      const result = parseResult(stdout);
      if (result && !result.is_error) return { condition: "connected" };
      if (proc.signalCode) return { condition: "refused", error: "Claude Code took too long to answer." };
      const error = (typeof result?.result === "string" && result.result) || stderrTail(stderr) || `Claude Code exited with code ${code}.`;
      return { condition: signInFailure(error) ?? "refused", error };
    },
  };
}

function parseResult(stdout: string): { is_error?: boolean; result?: unknown } | null {
  try {
    const value = JSON.parse(stdout);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}
