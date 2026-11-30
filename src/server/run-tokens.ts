// The tokens a Run used, as Claude reports them on its messages and its result.
import type { ClaudeEvent } from "./claude/runner.ts";

export type RunTokens = { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };

/** A Run row's token columns; all NULL until the Run starts. */
export type TokenColumns = { inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null };

export const TOKEN_COLUMNS = `input_tokens AS inputTokens, output_tokens AS outputTokens,
  cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens`;

/** The Run's tokens from its row, or null when it hasn't started. */
export function tokensOf({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }: TokenColumns): RunTokens | null {
  if (inputTokens === null || outputTokens === null || cacheReadTokens === null || cacheWriteTokens === null) return null;
  return withTotal({ input: inputTokens, output: outputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens });
}

/** Takes a Run row's token columns off it, putting its `tokens` in their place. */
export function withTokens<T extends TokenColumns>(row: T): Omit<T, keyof TokenColumns> & { tokens: RunTokens | null } {
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, ...rest } = row;
  return { ...rest, tokens: tokensOf({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }) };
}

type TokenCounts = Omit<RunTokens, "total">;

/**
 * A started Run's tokens, following its events: an `assistant` event adds its message's usage the first time that
 * message arrives (the stream repeats it for each content block); a `result` event with usage settles its turn on
 * Claude's own totals for it, on top of the turns before.
 */
export function createTokenTally() {
  let tally: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let settled: TokenCounts = tally; // the totals of the turns that have ended
  const counted = new Set<string>(); // the IDs of the messages already added

  /** The Run's tokens after `event`, or null when it changes nothing. */
  return function follow(event: ClaudeEvent): RunTokens | null {
    if (event.type === "result") {
      const counts = countsOf(event.usage);
      if (!counts) return null;
      tally = settled = addTokens(settled, counts);
    } else if (event.type === "assistant") {
      const message = event.message as { id?: unknown; usage?: unknown } | undefined;
      const counts = countsOf(message?.usage);
      if (!counts) return null;
      if (typeof message?.id === "string") {
        if (counted.has(message.id)) return null;
        counted.add(message.id);
      }
      tally = addTokens(tally, counts);
    } else return null;
    return withTotal(tally);
  };
}

/** The sum of two token counts, with its total. */
export function addTokens(a: TokenCounts, b: TokenCounts): RunTokens {
  return withTotal({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });
}

const withTotal = (t: TokenCounts): RunTokens => ({ ...t, total: t.input + t.output + t.cacheRead + t.cacheWrite });

function countsOf(usage: unknown): TokenCounts | null {
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const count = (key: string) => (typeof u[key] === "number" ? (u[key] as number) : 0);
  return {
    input: count("input_tokens"),
    output: count("output_tokens"),
    cacheRead: count("cache_read_input_tokens"),
    cacheWrite: count("cache_creation_input_tokens"),
  };
}
