import { cachedCredentials, keychainPat, PAT_REUSE_MS, runCommand, type CommandRunner } from "../credentials.ts";
import { TrackerError } from "../tracker.ts";
import { KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, PAT_SETUP_COMMAND } from "./keychain.ts";

/**
 * Returns an Authorization header for GitHub: the `gh` CLI's token when `gh` is signed in to github.com, otherwise a PAT
 * from the macOS Keychain. Either is reused for a few minutes, and concurrent callers share one lookup.
 */
export function createGitHubCredentialProvider(run: CommandRunner = runCommand) {
  return cachedCredentials(async () => {
    const gh = await run(["gh", "auth", "token", "--hostname", "github.com"]);
    const token = gh.exitCode === 0 ? gh.stdout.trim() : "";
    if (token) return { credential: { authorization: `Bearer ${token}`, source: "gh" }, expiresAt: Date.now() + PAT_REUSE_MS };
    const pat = await keychainPat(run, KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT);
    if (!pat) {
      throw new TrackerError(`Not signed in to GitHub. Run \`gh auth login\`, or store a PAT with \`${PAT_SETUP_COMMAND}\`.`, "signed-out");
    }
    return { credential: { authorization: `Bearer ${pat}`, source: "pat" }, expiresAt: Date.now() + PAT_REUSE_MS };
  });
}
