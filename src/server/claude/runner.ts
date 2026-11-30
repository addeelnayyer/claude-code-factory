// The Claude Runner is the only module that starts Claude Code. Tests swap it for a scripted fake.
import type { Effort } from "../board.ts";

/** One line of `claude -p --output-format stream-json`: a JSON object with at least a `type`. */
export type ClaudeEvent = { type: string; [key: string]: unknown };

export type RunSpec = {
  /** The worktree Claude runs in, so it picks up that repo's skills and instructions. */
  cwd: string;
  /** The rendered Prompt: the first thing Claude hears. */
  prompt: string;
  /**
   * What the user tells Claude after the Prompt, in order. Claude's input stays open until it ends, and Claude exits once
   * it has finished what it heard. Omitted, Claude's input closes after the Prompt.
   */
  input?: AsyncIterable<UserMessage>;
  /** Appended to Claude's system prompt. */
  systemPrompt: string;
  /** The Claude session to resume, or null for a new one. */
  resumeSessionId: string | null;
  /** The Claude model and effort to use; omitted or null for Claude Code's own default. */
  model?: string | null;
  effort?: Effort | null;
  /** The Bucket's Allowlist: tool patterns Claude may use without asking. */
  allowedTools: string[];
  /**
   * When given, the only built-in tools Claude has, and no MCP servers but the orchestrator's own, whatever the user's
   * or repo's settings allow. A Run omits it, so it works like the user's own Claude Code.
   */
  onlyTools?: string[];
  /** A JSON schema Claude's final result must match; it then comes as the result event's `structured_output`. */
  jsonSchema?: object;
  /** Asks the user about a tool call that isn't allowed, resolving once they answer. */
  askPermission(request: PermissionRequest): Promise<PermissionDecision>;
};

/**
 * Something the user tells a running Claude: heard once the tool calls under way finish (`next`), or at once, cancelling
 * them (`now`).
 */
export type UserMessage = { text: string; timing: "next" | "now" };

/** A Run's input, which its owner sends user messages on and ends. */
export type RunInput = { messages: AsyncIterable<UserMessage>; send(message: UserMessage): void; end(): void };

/**
 * An open Run input, for one reader. Messages sent before Claude reads them wait in order, and are still read after
 * `end`; sends after `end` are dropped. A reader that stops early drops whatever was waiting.
 */
export function createRunInput(): RunInput {
  const waiting: UserMessage[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const notify = () => {
    wake?.();
    wake = null;
  };
  return {
    messages: {
      [Symbol.asyncIterator]: () => ({
        async next(): Promise<IteratorResult<UserMessage>> {
          while (!waiting.length && !ended) await new Promise<void>(resolve => (wake = resolve));
          const message = waiting.shift();
          return message ? { value: message, done: false } : { value: undefined, done: true };
        },
        // A reader that stops early ends the input, so nothing waits on it.
        async return(): Promise<IteratorResult<UserMessage>> {
          ended = true;
          waiting.length = 0;
          notify();
          return { value: undefined, done: true };
        },
      }),
    },
    send(message) {
      if (ended) return;
      waiting.push(message);
      notify();
    },
    end() {
      ended = true;
      notify();
    },
  };
}

/** A tool call Claude wants to make that isn't on the Allowlist. */
export type PermissionRequest = { toolName: string; input: Record<string, unknown> };

/**
 * The answer Claude gets: go ahead, or don't (with why). An allow may carry the input Claude runs the call with instead
 * of its own, such as AskUserQuestion's questions with the user's answers.
 */
export type PermissionDecision = { behavior: "allow"; updatedInput?: Record<string, unknown> } | { behavior: "deny"; message: string };

export interface ClaudeRunner {
  /**
   * Runs Claude headless and yields each event as it arrives. The iteration ends when Claude exits, and throws
   * ClaudeRunError when it exits unsuccessfully or can't be started. Aborting `signal` stops Claude; the iteration then
   * ends, without an error, only once Claude has exited.
   */
  run(spec: RunSpec, opts?: { signal?: AbortSignal }): AsyncIterable<ClaudeEvent>;
}

/** Thrown when Claude can't be started or exits unsuccessfully; the message is safe to show the user. */
export class ClaudeRunError extends Error {}
