import { afterEach, describe, expect, test } from "bun:test";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

describe("Unblocking States", () => {
  test("offers each type's States across the configured projects, marking those already done as such", async () => {
    h = await createHarness();
    h.ado.setStates("Web", "Task", [
      { name: "New", closed: false },
      { name: "DEV - Completed", closed: false },
      { name: "Closed", closed: true },
    ]);
    h.ado.setStates("Api", "Task", [
      { name: "New", closed: false },
      { name: "QA - Completed", closed: false },
      { name: "Closed", closed: true },
    ]);
    h.ado.setStates("Web", "Bug", [
      { name: "Active", closed: false },
      { name: "DEV - Resolved", closed: false, resolved: true },
      { name: "Closed", closed: true },
    ]);
    h.ado.setStates("Api", "Bug", [
      { name: "Active", closed: false },
      { name: "DEV - Resolved", closed: false },
      { name: "Closed", closed: true },
    ]);
    await h.configure(["Web", "Api"]);

    const res = await h.get("/api/settings/unblocking-states");

    expect(res.status).toBe(200);
    const byType = Object.fromEntries(res.body.map((t: { type: string; states: unknown }) => [t.type, t.states]));
    expect(byType.Task).toEqual([
      { name: "New", done: false },
      { name: "DEV - Completed", done: false },
      { name: "Closed", done: true },
      { name: "QA - Completed", done: false },
    ]);
    // Done by category in one project but not the other, so it can still be chosen.
    expect(byType.Bug).toEqual([
      { name: "Active", done: false },
      { name: "DEV - Resolved", done: false },
      { name: "Closed", done: true },
    ]);
    expect(byType["User Story"]).toEqual([
      { name: "New", done: false },
      { name: "Active", done: false },
      { name: "Resolved", done: true },
      { name: "Closed", done: true },
      { name: "Removed", done: true },
    ]);
  });

  test("offers none without an Azure DevOps organization", async () => {
    h = await createHarness();
    await h.configure([], { organization: "", repositories: ["octo/web"] });

    const res = await h.get("/api/settings/unblocking-states");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  test("are kept with Settings, each name trimmed and without repeats or empty types", async () => {
    h = await createHarness();

    const res = await h.configure(["Web"], { unblockingStates: { Task: [" DEV - Completed ", "DEV - Completed", ""], Bug: [] } });

    expect(res.status).toBe(200);
    expect((await h.get("/api/settings")).body.unblockingStates).toEqual({ Task: ["DEV - Completed"] });
  });

  test("refuses Unblocking States that aren't lists of State names", async () => {
    h = await createHarness();

    const res = await h.put("/api/settings", { organization: "contoso", projects: ["Web"], runLimit: 1, readyTag: "r", pollInterval: 5, unblockingStates: { Task: "Closed" } });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Unblocking States must be lists of State names, by Work Item type.");
  });
});
