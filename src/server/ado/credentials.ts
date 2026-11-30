import { cachedCredentials, keychainPat, PAT_REUSE_MS, runCommand, type CommandRunner, type Found } from "../credentials.ts";
import { TrackerError } from "../tracker.ts";
import { KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, PAT_SETUP_COMMAND } from "./keychain.ts";

export type { CommandRunner, Credential, CredentialProvider } from "../credentials.ts";

// Azure DevOps' well-known Entra resource ID.
const ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";

/** The command that signs `az` in where this Instance looks: its own Azure folder, when it has one. */
export function azLoginCommand() {
  const folder = process.env.AZURE_CONFIG_DIR;
  return folder ? `AZURE_CONFIG_DIR=${folder} az login` : "az login";
}

/**
 * Returns an Authorization header for ADO: an `az` CLI token when `az` is logged in, otherwise a PAT
 * from the macOS Keychain. `az` tokens are cached until shortly before they expire, PATs for a few minutes,
 * and concurrent callers share one lookup.
 */
export function createCredentialProvider(run: CommandRunner = runCommand) {
  async function fromAz(): Promise<Found | null> {
    const res = await run(["az", "account", "get-access-token", "--resource", ADO_RESOURCE, "--output", "json"]);
    if (res.exitCode !== 0) return null;
    let token: { accessToken?: string; expires_on?: number };
    try {
      token = JSON.parse(res.stdout);
    } catch {
      return null; // unexpected az output: fall back to the Keychain
    }
    const { accessToken, expires_on } = token;
    if (!accessToken) return null;
    const expiresAt = expires_on ? expires_on * 1000 - 5 * 60_000 : Date.now() + 30 * 60_000;
    return { credential: { authorization: `Bearer ${accessToken}`, source: "az" }, expiresAt };
  }

  return cachedCredentials(async () => {
    const az = await fromAz();
    if (az) return az;
    const pat = await keychainPat(run, KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    if (!pat) {
      throw new TrackerError(`Not signed in to Azure DevOps. Run \`${azLoginCommand()}\`, or store a PAT with \`${PAT_SETUP_COMMAND}\`.`, "signed-out");
    }
    return { credential: { authorization: `Basic ${Buffer.from(`:${pat}`).toString("base64")}`, source: "pat" }, expiresAt: Date.now() + PAT_REUSE_MS };
  });
}
