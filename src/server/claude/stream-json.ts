// What every headless `claude` the board starts shares: its environment, its stream-json output and its stderr.

/** The board's environment, minus what makes Claude refuse to start when the board itself was launched from Claude Code. */
export function claudeEnv(): Record<string, string | undefined> {
  const { CLAUDECODE, ...env } = process.env;
  return env;
}

/** Each stream-json event Claude prints, as it arrives; any other line it prints is skipped. */
export async function* streamJson(stdout: ReadableStream<Uint8Array>): AsyncGenerator<{ type: string; [key: string]: unknown }> {
  const reader = stdout.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      buffer += chunk.value;
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const event = parse(line);
        if (event) yield event;
      }
    }
    const last = parse(buffer);
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

/** The end of what Claude printed to stderr, to explain why it exited; empty when it printed nothing. */
export const stderrTail = (stderr: string) => stderr.trim().split("\n").slice(-5).join("\n");

function parse(line: string) {
  if (!line.trim()) return null;
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" && typeof value.type === "string" ? value : null;
  } catch {
    return null;
  }
}
