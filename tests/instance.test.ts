import { afterEach, describe, expect, test } from "bun:test";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const manifest = async () => (await h.get("/manifest.webmanifest")).body;

describe("The Instance's name", () => {
  test("is absent when the orchestrator isn't given one, and the app looks as it always has", async () => {
    h = await createHarness();
    expect((await h.get("/api/instance")).body).toEqual({ name: null, azLogin: "az login" });
    expect(await manifest()).toMatchObject({ name: "claude-code-factory", short_name: "cc·factory" });
  });

  test("tells the app how to sign in to its own Azure folder", async () => {
    process.env.AZURE_CONFIG_DIR = "/Users/me/.azure-personal";
    try {
      h = await createHarness({ instanceName: "personal" });
      expect((await h.get("/api/instance")).body).toEqual({ name: "personal", azLogin: "AZURE_CONFIG_DIR=/Users/me/.azure-personal az login" });
    } finally {
      delete process.env.AZURE_CONFIG_DIR;
    }
  });

  test("is given to the app and names the installed app", async () => {
    h = await createHarness({ instanceName: "work" });
    expect((await h.get("/api/instance")).body).toEqual({ name: "work", azLogin: "az login" });
    expect(await manifest()).toMatchObject({ name: "claude-code-factory (work)", short_name: "cc·factory work", start_url: "/" });
  });
});
