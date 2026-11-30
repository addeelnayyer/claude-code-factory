// What the Tracker credential providers share: running the commands that look a credential up, and caching what they find.
import type { CredentialSource } from "./tracker.ts";

export type Credential = { authorization: string; source: CredentialSource };
/** Runs `cmd`, ending it after `timeoutMs` when given; a command that isn't installed exits 127. */
export type CommandRunner = (cmd: string[], opts?: { timeoutMs?: number }) => Promise<{ exitCode: number; stdout: string }>;
/** A credential, and when to stop reusing it. */
export type Found = { credential: Credential; expiresAt: number };

// How long to reuse a PAT (or the knowledge that the CLI is signed out) before checking again.
export const PAT_REUSE_MS = 5 * 60_000;

export const runCommand: CommandRunner = async (cmd, { timeoutMs } = {}) => {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", timeout: timeoutMs });
    const stdout = await new Response(proc.stdout).text();
    return { exitCode: await proc.exited, stdout };
  } catch {
    return { exitCode: 127, stdout: "" }; // command not installed
  }
};

/**
 * Caches what `lookUp` finds until it expires, and shares one lookup between concurrent callers. `lookUp` throws
 * TrackerError when there's no credential.
 */
export function cachedCredentials(lookUp: () => Promise<Found>) {
  let cached: Found | null = null;
  let pending: Promise<Credential> | null = null;

  return {
    get(): Promise<Credential> {
      if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.credential);
      pending ??= lookUp()
        .then(found => (cached = found).credential)
        .finally(() => (pending = null));
      return pending;
    },
    /** Forgets the cached credential, e.g. after the Tracker rejects it. */
    invalidate() {
      cached = null;
    },
  };
}

export type CredentialProvider = ReturnType<typeof cachedCredentials>;
