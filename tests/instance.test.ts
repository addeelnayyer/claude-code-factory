import { afterEach, describe, expect, test } from "bun:test";
import { createPatStore } from "../src/server/pat-store.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

// The harness's PAT store is macOS's Keychain unless a test says otherwise.
const KEYCHAIN_SETUP = {
  ado: "security add-generic-password -U -s claude-code-factory -a ado-pat -w",
  github: "security add-generic-password -U -s claude-code-factory-github -a github-pat -w",
};

const manifest = async () => (await h.get("/manifest.webmanifest")).body;

describe("The Instance's name", () => {
  test("is absent when the orchestrator isn't given one, and the app looks as it always has", async () => {
    h = await createHarness();
    expect((await h.get("/api/instance")).body).toEqual({ name: null, azLogin: "az login", patSetup: KEYCHAIN_SETUP });
    expect(await manifest()).toMatchObject({ name: "claude-code-factory", short_name: "cc·factory" });
  });

  test("tells the app how to sign in to its own Azure folder", async () => {
    process.env.AZURE_CONFIG_DIR = "/Users/me/.azure-personal";
    try {
      h = await createHarness({ instanceName: "personal" });
      expect((await h.get("/api/instance")).body).toEqual({ name: "personal", azLogin: "AZURE_CONFIG_DIR=/Users/me/.azure-personal az login", patSetup: KEYCHAIN_SETUP });
    } finally {
      delete process.env.AZURE_CONFIG_DIR;
    }
  });

  test("is given to the app and names the installed app", async () => {
    h = await createHarness({ instanceName: "work" });
    expect((await h.get("/api/instance")).body).toEqual({ name: "work", azLogin: "az login", patSetup: KEYCHAIN_SETUP });
    expect(await manifest()).toMatchObject({ name: "claude-code-factory (work)", short_name: "cc·factory work", start_url: "/" });
  });
});

describe("The commands that store a PAT", () => {
  const noCommands = async () => ({ exitCode: 1, stdout: "" });

  test("are the Keychain's on macOS", async () => {
    h = await createHarness({ pats: createPatStore({ run: noCommands, platform: "darwin" }) });
    expect((await h.get("/api/instance")).body.patSetup).toEqual(KEYCHAIN_SETUP);
  });

  test("are the Instance's environment variables on Linux without a Secret Service", async () => {
    h = await createHarness({ pats: createPatStore({ run: noCommands, platform: "linux", env: {}, has: () => false }) });
    expect((await h.get("/api/instance")).body.patSetup).toEqual({ ado: "export CCF_ADO_PAT=<your token>", github: "export CCF_GITHUB_PAT=<your token>" });
  });
});
