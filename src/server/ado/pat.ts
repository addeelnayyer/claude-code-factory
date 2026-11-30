import type { Pat } from "../pat-store.ts";

/** Azure DevOps' fallback PAT, which every Instance shares unless one sets its own in its environment. */
export const ADO_PAT: Pat = { service: "claude-code-factory", account: "ado-pat", envVar: "CCF_ADO_PAT" };
