import { parseRemoteUrl } from "../remote-url.ts";

/**
 * Identifies the ADO repo that a git remote URL points at, as "organization/project/repo" in lower case
 * (ADO names are case-insensitive), or null when it isn't an ADO URL. Covers the HTTPS and SSH forms of both
 * dev.azure.com and the older {organization}.visualstudio.com.
 */
export function adoRepoKey(url: string): string | null {
  const u = parseRemoteUrl(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.split("/").filter(Boolean);

  if (host === "ssh.dev.azure.com" || host === "vs-ssh.visualstudio.com") {
    return path.length === 4 && path[0] === "v3" ? key(path[1]!, path[2]!, path[3]!) : null;
  }

  let organization: string;
  if (host === "dev.azure.com") organization = path.shift() ?? "";
  else if (host.endsWith(".visualstudio.com")) {
    organization = host.slice(0, -".visualstudio.com".length);
    if (path[0]?.toLowerCase() === "defaultcollection") path.shift();
  } else return null;

  // {project}/_git/{repo}, or just _git/{repo} for the repo named after its project.
  const gitAt = path.indexOf("_git");
  if (!organization || gitAt < 0 || gitAt > 1 || path.length !== gitAt + 2) return null;
  const repo = path[gitAt + 1]!;
  return key(organization, gitAt === 1 ? path[0]! : repo, repo);
}

function key(organization: string, project: string, repo: string): string | null {
  try {
    // git tolerates a trailing ".git" on any remote URL.
    return [organization, project, repo.replace(/\.git$/i, "")].map(p => decodeURIComponent(p).toLowerCase()).join("/");
  } catch {
    return null; // a malformed %-escape
  }
}
