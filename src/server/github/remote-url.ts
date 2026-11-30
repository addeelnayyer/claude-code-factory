import { parseRemoteUrl } from "../remote-url.ts";

/**
 * Identifies the github.com repository that a git remote URL points at, as "owner/repo" in lower case (GitHub names are
 * case-insensitive), or null when it isn't a github.com repository URL. Covers HTTPS and SSH, scp-like or `ssh://`.
 */
export function githubRepoKey(url: string): string | null {
  const u = parseRemoteUrl(url);
  if (!u || u.hostname.toLowerCase() !== "github.com") return null;
  const path = u.pathname.split("/").filter(Boolean);
  if (path.length !== 2) return null;
  // git tolerates a trailing ".git" on any remote URL.
  const [owner, repo] = [path[0]!, path[1]!.replace(/\.git$/i, "")];
  return owner && repo ? `${owner}/${repo}`.toLowerCase() : null;
}
