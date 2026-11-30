import { createPatStore } from "../../src/server/pat-store.ts";

/**
 * A PAT store for `platform` that finds nothing in the OS secret store, never running a command: for tests that look
 * only at its setup commands. On Linux, `secretTool` says whether the Secret Service is there.
 */
export const fakePatStore = (platform: NodeJS.Platform, { env = {}, secretTool = false }: { env?: Record<string, string>; secretTool?: boolean } = {}) =>
  createPatStore({ run: async () => ({ exitCode: 1, stdout: "" }), platform, env, has: cmd => secretTool && cmd === "secret-tool" });
