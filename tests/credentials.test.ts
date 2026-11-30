import { describe, expect, test } from "bun:test";
import { createCredentialProvider, type CommandRunner } from "../src/server/ado/credentials.ts";
import { createGitHubCredentialProvider } from "../src/server/github/credentials.ts";
import { createPatStore } from "../src/server/pat-store.ts";
import { TrackerError } from "../src/server/tracker.ts";

type Cli<T> = T | "logged out" | "not installed";

/**
 * A command runner answering `az`, `gh` and the OS secret store (`security` or `secret-tool`) as scripted, recording
 * what was run; the store holds `keychain` under any service and account but `keychainFor`'s, when given.
 */
function commands({
  az,
  gh,
  keychain,
  keychainFor,
}: {
  az?: Cli<{ accessToken: string; expires_on?: number }>;
  gh?: Cli<string>;
  keychain?: string;
  keychainFor?: { service: string; account: string };
}) {
  const ran: string[] = [];
  const looked: string[][] = [];
  const run: CommandRunner = async cmdLine => {
    const [cmd] = cmdLine;
    ran.push(cmd!);
    if (cmd === "gh") {
      if (gh === undefined || gh === "logged out") return { exitCode: 1, stdout: "" };
      if (gh === "not installed") return { exitCode: 127, stdout: "" };
      return { exitCode: 0, stdout: `${gh}\n` };
    }
    if (cmd === "az") {
      if (az === undefined || az === "logged out") return { exitCode: 1, stdout: "" };
      if (az === "not installed") return { exitCode: 127, stdout: "" };
      return { exitCode: 0, stdout: JSON.stringify(az) };
    }
    looked.push(cmdLine);
    // `security find-generic-password -s <service> -a <account>`, or `secret-tool lookup service <service> account <account>`
    const service = cmdLine[cmdLine.indexOf(cmd === "secret-tool" ? "service" : "-s") + 1];
    const account = cmdLine[cmdLine.indexOf(cmd === "secret-tool" ? "account" : "-a") + 1];
    const holds = keychain !== undefined && (!keychainFor || (keychainFor.service === service && keychainFor.account === account));
    return holds ? { exitCode: 0, stdout: `${keychain}\n` } : { exitCode: 44, stdout: "" };
  };
  return { run, ran, looked };
}

/** The PAT store on macOS, whatever machine runs the tests, with nothing in the environment. */
const mac = (run: CommandRunner) => createPatStore({ run, platform: "darwin", env: {} });

describe("The ADO credential provider", () => {
  test("signs in through az when az is logged in", async () => {
    const { run, ran } = commands({ az: { accessToken: "tok", expires_on: Date.now() / 1000 + 3600 }, keychain: "pat" });
    expect(await createCredentialProvider(run, mac(run)).get()).toEqual({ authorization: "Bearer tok", source: "az" });
    expect(ran).toEqual(["az"]);
  });

  test("falls back to the Keychain PAT when az is logged out", async () => {
    const { run } = commands({ az: "logged out", keychain: "secret" });
    expect(await createCredentialProvider(run, mac(run)).get()).toEqual({ authorization: `Basic ${btoa(":secret")}`, source: "pat" });
  });

  test("falls back to the Keychain PAT when az isn't installed", async () => {
    const { run } = commands({ az: "not installed", keychain: "secret" });
    expect((await createCredentialProvider(run, mac(run)).get()).source).toBe("pat");
  });

  test("is signed out when there's neither an az session nor a PAT", async () => {
    const { run } = commands({ az: "logged out" });
    const error = await createCredentialProvider(run, mac(run)).get().catch(e => e);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.kind).toBe("signed-out");
    expect(error.message).toStartWith("Not signed in to Azure DevOps.");
  });

  test("names the Instance's own Azure folder when signed out of it", async () => {
    process.env.AZURE_CONFIG_DIR = "/Users/me/.azure-personal";
    try {
      const { run } = commands({ az: "logged out" });
      const error = await createCredentialProvider(run, mac(run)).get().catch(e => e);
      expect(error.message).toContain("Run `AZURE_CONFIG_DIR=/Users/me/.azure-personal az login`");
    } finally {
      delete process.env.AZURE_CONFIG_DIR;
    }
  });

  test("reuses the credential until it's invalidated", async () => {
    const { run, ran } = commands({ az: { accessToken: "tok", expires_on: Date.now() / 1000 + 3600 } });
    const credentials = createCredentialProvider(run, mac(run));
    await credentials.get();
    await credentials.get();
    expect(ran).toEqual(["az"]);
    credentials.invalidate();
    await credentials.get();
    expect(ran).toEqual(["az", "az"]);
  });
});

describe("The GitHub credential provider", () => {
  test("signs in with gh's token when gh is signed in", async () => {
    const { run, ran } = commands({ gh: "gho_token", keychain: "pat" });
    expect(await createGitHubCredentialProvider(run, mac(run)).get()).toEqual({ authorization: "Bearer gho_token", source: "gh" });
    expect(ran).toEqual(["gh"]);
  });

  test("falls back to the GitHub PAT kept in the Keychain under its own service name when gh is signed out", async () => {
    const { run, looked } = commands({ gh: "logged out", keychain: "ghp_secret", keychainFor: { service: "claude-code-factory-github", account: "github-pat" } });
    expect(await createGitHubCredentialProvider(run, mac(run)).get()).toEqual({ authorization: "Bearer ghp_secret", source: "pat" });
    expect(looked).toHaveLength(1);
  });

  test("falls back to the Keychain PAT when gh isn't installed", async () => {
    const { run } = commands({ gh: "not installed", keychain: "ghp_secret" });
    expect((await createGitHubCredentialProvider(run, mac(run)).get()).source).toBe("pat");
  });

  test("never uses ADO's Keychain PAT", async () => {
    const { run } = commands({ gh: "logged out", keychain: "ado-secret", keychainFor: { service: "claude-code-factory", account: "ado-pat" } });
    const error = await createGitHubCredentialProvider(run, mac(run)).get().catch(e => e);
    expect(error.kind).toBe("signed-out");
  });

  test("is signed out when there's neither a gh session nor a PAT", async () => {
    const { run } = commands({ gh: "logged out" });
    const error = await createGitHubCredentialProvider(run, mac(run)).get().catch(e => e);
    expect(error).toBeInstanceOf(TrackerError);
    expect(error.kind).toBe("signed-out");
    expect(error.message).toStartWith("Not signed in to GitHub.");
    expect(error.message).toContain("gh auth login");
  });

  test("reuses the credential until it's invalidated, sharing one lookup between concurrent callers", async () => {
    const { run, ran } = commands({ gh: "gho_token" });
    const credentials = createGitHubCredentialProvider(run, mac(run));
    await Promise.all([credentials.get(), credentials.get()]);
    await credentials.get();
    expect(ran).toEqual(["gh"]);
    credentials.invalidate();
    await credentials.get();
    expect(ran).toEqual(["gh", "gh"]);
  });

  test("looks again after being signed out", async () => {
    const script: { gh: Cli<string> } = { gh: "logged out" };
    const ran: string[] = [];
    const run: CommandRunner = async ([cmd]) => {
      ran.push(cmd!);
      return cmd === "gh" && script.gh !== "logged out" ? { exitCode: 0, stdout: "gho_token" } : { exitCode: 1, stdout: "" };
    };
    const credentials = createGitHubCredentialProvider(run, mac(run));
    expect((await credentials.get().catch(e => e)).kind).toBe("signed-out");
    script.gh = "gho_token";
    expect((await credentials.get()).source).toBe("gh");
  });
});

describe("The PAT fallback", () => {
  const linux = (run: CommandRunner, { env = {}, secretTool = true }: { env?: Record<string, string>; secretTool?: boolean } = {}) =>
    createPatStore({ run, platform: "linux", env, has: cmd => secretTool && cmd === "secret-tool" });

  test("on Linux, finds ADO's PAT in the Secret Service through secret-tool", async () => {
    const { run, looked } = commands({ az: "logged out", keychain: "secret", keychainFor: { service: "claude-code-factory", account: "ado-pat" } });
    expect(await createCredentialProvider(run, linux(run)).get()).toEqual({ authorization: `Basic ${btoa(":secret")}`, source: "pat" });
    expect(looked).toEqual([["secret-tool", "lookup", "service", "claude-code-factory", "account", "ado-pat"]]);
  });

  test("falls back to the Instance's environment when the OS secret store holds no PAT", async () => {
    const { run } = commands({ gh: "logged out" });
    const pats = linux(run, { env: { CCF_GITHUB_PAT: "ghp_env\n" } });
    expect(await createGitHubCredentialProvider(run, pats).get()).toEqual({ authorization: "Bearer ghp_env", source: "pat" });
  });

  test("prefers the Instance's own PAT, in its environment, to the one all Instances share in the OS secret store", async () => {
    const { run, looked } = commands({ az: "logged out", keychain: "shared" });
    const pats = createPatStore({ run, platform: "darwin", env: { CCF_ADO_PAT: "own" } });
    expect((await createCredentialProvider(run, pats).get()).authorization).toBe(`Basic ${btoa(":own")}`);
    expect(looked).toEqual([]);
  });

  test("on Linux without secret-tool, reads only the environment", async () => {
    const { run, looked } = commands({ az: "logged out", keychain: "stored" });
    const pats = linux(run, { env: { CCF_ADO_PAT: "from-env" }, secretTool: false });
    expect((await createCredentialProvider(run, pats).get()).authorization).toBe(`Basic ${btoa(":from-env")}`);
    expect(looked).toEqual([]);
  });

  test("tells a signed-out user the command that stores a PAT on their machine", async () => {
    const { run } = commands({ gh: "logged out" });
    const error = await createGitHubCredentialProvider(run, linux(run)).get().catch(e => e);
    expect(error.message).toContain("`secret-tool store --label=claude-code-factory-github service claude-code-factory-github account github-pat`");
  });

  test("names the setup command for each kind of machine", () => {
    const run: CommandRunner = async () => ({ exitCode: 1, stdout: "" });
    const pat = { service: "svc", account: "acct", envVar: "CCF_X_PAT" };
    expect(createPatStore({ run, platform: "darwin" }).setupCommand(pat)).toBe("security add-generic-password -U -s svc -a acct -w");
    expect(linux(run).setupCommand(pat)).toBe("secret-tool store --label=svc service svc account acct");
    expect(linux(run, { secretTool: false }).setupCommand(pat)).toBe("export CCF_X_PAT=<your token>");
  });

  test("for a service Instance without a Secret Service, names its environment file and restarts it", () => {
    const run: CommandRunner = async () => ({ exitCode: 1, stdout: "" });
    const env = { CCF_ENV_FILE: "/home/me/.config/claude-code-factory/work.env", CCF_INSTANCE_NAME: "work" };
    expect(linux(run, { env, secretTool: false }).setupCommand({ service: "svc", account: "acct", envVar: "CCF_X_PAT" })).toBe(
      "echo 'CCF_X_PAT=<your token>' >> /home/me/.config/claude-code-factory/work.env && chmod 600 /home/me/.config/claude-code-factory/work.env" +
        " && systemctl --user restart claude-code-factory-work.service",
    );
  });
});
