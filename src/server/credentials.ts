// What the Tracker credential providers share: running the commands that look a credential up, and caching what they find.
import type { CredentialSource } from "./tracker.ts";

export type Credential = { authorization: string; source: CredentialSource };
export type CommandRunner = (cmd: string[]) => Promise<{ exitCode: number; stdout: string }>;
/** A credential, and when to stop reusing it. */
export type Found = { credential: Credential; expiresAt: number };

// How long to reuse a Keychain PAT (or the knowledge that the CLI is signed out) before checking again.
export const PAT_REUSE_MS = 5 * 60_000;

export const runCommand: CommandRunner = async cmd => {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" });
    const stdout = await new Response(proc.stdout).text();
    return { exitCode: await proc.exited, stdout };
  } catch {
    return { exitCode: 127, stdout: "" }; // command not installed
  }
};

/** The PAT stored in the macOS Keychain under `service` and `account`, or null when there's none. */
export async function keychainPat(run: CommandRunner, service: string, account: string): Promise<string | null> {
  const res = await run(["security", "find-generic-password", "-s", service, "-a", account, "-w"]);
  const pat = res.stdout.trim();
  return res.exitCode !== 0 || !pat ? null : pat;
}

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
