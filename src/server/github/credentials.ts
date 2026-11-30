import { cachedCredentials, PAT_REUSE_MS, runCommand, type CommandRunner } from "../credentials.ts";
import { TrackerError } from "../tracker.ts";
import { createPatStore, type PatStore } from "../pat-store.ts";
import { GITHUB_PAT } from "./pat.ts";

/**
 * Returns an Authorization header for GitHub: the `gh` CLI's token when `gh` is signed in to github.com, otherwise a PAT
 * from the OS secret store or the environment. Either is reused for a few minutes, and concurrent callers share one lookup.
 */
export function createGitHubCredentialProvider(run: CommandRunner = runCommand, pats: PatStore = createPatStore({ run })) {
  return cachedCredentials(async () => {
    const gh = await run(["gh", "auth", "token", "--hostname", "github.com"]);
    const token = gh.exitCode === 0 ? gh.stdout.trim() : "";
    if (token) return { credential: { authorization: `Bearer ${token}`, source: "gh" }, expiresAt: Date.now() + PAT_REUSE_MS };
    const pat = await pats.find(GITHUB_PAT);
    if (!pat) {
      throw new TrackerError(`Not signed in to GitHub. Run \`gh auth login\`, or store a PAT with \`${pats.setupCommand(GITHUB_PAT)}\`.`, "signed-out");
    }
    return { credential: { authorization: `Bearer ${pat}`, source: "pat" }, expiresAt: Date.now() + PAT_REUSE_MS };
  });
}
