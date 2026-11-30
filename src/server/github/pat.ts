import type { Pat } from "../pat-store.ts";

/** GitHub's fallback PAT, under its own name so it never mixes with Azure DevOps'. */
export const GITHUB_PAT: Pat = { service: "claude-code-factory-github", account: "github-pat", envVar: "CCF_GITHUB_PAT" };
