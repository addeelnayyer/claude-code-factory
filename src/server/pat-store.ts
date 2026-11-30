// Where each Tracker's fallback personal access token lives: a variable in the Instance's environment, which is that
// Instance's own, then the OS secret store (the Keychain on macOS, the Secret Service through `secret-tool` on Linux),
// which every Instance shares. Headless Linux and WSL2 often have no Secret Service, so there the variable is the only
// place; an Instance run by scripts/service.sh reads it from its environment file, CCF_ENV_FILE, and restarts with
// CCF_RESTART_COMMAND to read it again.
import { runCommand, type CommandRunner } from "./credentials.ts";

/** One Tracker's fallback PAT: its name in the OS secret store, and the environment variable that may hold it instead. */
export type Pat = { service: string; account: string; envVar: string };

const LOOKUP_TIMEOUT_MS = 5_000;

type Store = { lookUp: (pat: Pat) => string[]; setUp: (pat: Pat) => string };

// `-U` lets the setup command replace a PAT the Tracker no longer accepts.
const KEYCHAIN: Store = {
  lookUp: ({ service, account }) => ["security", "find-generic-password", "-s", service, "-a", account, "-w"],
  setUp: ({ service, account }) => `security add-generic-password -U -s ${service} -a ${account} -w`,
};
const SECRET_SERVICE: Store = {
  lookUp: ({ service, account }) => ["secret-tool", "lookup", "service", service, "account", account],
  setUp: ({ service, account }) => `secret-tool store --label=${service} service ${service} account ${account}`,
};

export function createPatStore({
  run = runCommand,
  platform = process.platform,
  env = process.env,
  has = (cmd: string) => Bun.which(cmd) !== null,
}: { run?: CommandRunner; platform?: NodeJS.Platform; env?: Record<string, string | undefined>; has?: (cmd: string) => boolean } = {}) {
  const store = platform === "darwin" ? KEYCHAIN : platform === "linux" && has("secret-tool") ? SECRET_SERVICE : null;

  return {
    /** The Instance's own PAT from its environment, else the shared one from the OS secret store; null when neither holds one. */
    async find(pat: Pat): Promise<string | null> {
      const own = env[pat.envVar]?.trim();
      if (own) return own;
      if (!store) return null;
      // A Secret Service that's locked or not running may never answer.
      const res = await run(store.lookUp(pat), { timeoutMs: LOOKUP_TIMEOUT_MS });
      const found = res.stdout.trim();
      return res.exitCode === 0 && found ? found : null;
    },
    /** The command that stores the PAT where this machine keeps it: the shared secret store, else the Instance's environment. */
    setupCommand(pat: Pat): string {
      if (store) return store.setUp(pat);
      const file = env.CCF_ENV_FILE;
      if (!file) return `export ${pat.envVar}=<your token>`;
      const restart = env.CCF_RESTART_COMMAND ? ` && ${env.CCF_RESTART_COMMAND}` : "";
      return `echo '${pat.envVar}=<your token>' >> ${file} && chmod 600 ${file}${restart}`;
    },
  };
}

export type PatStore = ReturnType<typeof createPatStore>;
