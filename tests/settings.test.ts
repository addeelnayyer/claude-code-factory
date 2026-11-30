import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROLLING_DAYS } from "../src/server/settings.ts";
import { createHarness, type Harness } from "./support/harness.ts";

/** Settings that save, before any test changes them. */
const VALID = { organization: "contoso", projects: ["Web"], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5 };

let h: Harness;
let dir: string | undefined;
afterEach(async () => {
  setSystemTime();
  await h?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("Settings", () => {
  test("start empty", async () => {
    h = await createHarness();
    expect((await h.get("/api/settings")).body).toEqual({ organization: "", projects: [], repositories: [], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5, chime: true, chimeInterval: 2, creationCutoff: { kind: "all" }, unblockingStates: {} });
  });

  test("one organization and a list of projects persist across restarts", async () => {
    dir = mkdtempSync(join(tmpdir(), "cco-settings-"));
    const dbPath = join(dir, "app.sqlite");
    h = await createHarness({ dbPath });
    expect((await h.put("/api/settings", { organization: "contoso", projects: ["Web", "Api"], runLimit: 4, readyTag: "agent-ok", pollInterval: 15, chime: false, chimeInterval: 10 })).status).toBe(200);
    await h.close();

    h = await createHarness({ dbPath });
    expect((await h.get("/api/settings")).body).toEqual({ organization: "contoso", projects: ["Web", "Api"], repositories: [], runLimit: 4, readyTag: "agent-ok", pollInterval: 15, chime: false, chimeInterval: 10, creationCutoff: { kind: "all" }, unblockingStates: {} });
  });

  test("trim whitespace and drop blank or duplicate projects, leaving the Chime on, every 2 minutes, when not given", async () => {
    h = await createHarness();
    const res = await h.put("/api/settings", { organization: " contoso ", projects: ["Web", " Web ", "", "Api "], runLimit: 10, readyTag: " Ready ", pollInterval: 5 });
    expect(res.body).toEqual({ organization: "contoso", projects: ["Web", "Api"], repositories: [], runLimit: 10, readyTag: "Ready", pollInterval: 5, chime: true, chimeInterval: 2, creationCutoff: { kind: "all" }, unblockingStates: {} });
  });

  test("a list of GitHub repositories turns GitHub on without an organization", async () => {
    h = await createHarness();
    const res = await h.put("/api/settings", { repositories: ["octo/web", "octo/api"], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ organization: "", projects: [], repositories: ["octo/web", "octo/api"], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5, chime: true, chimeInterval: 2, creationCutoff: { kind: "all" }, unblockingStates: {} });
    expect((await h.get("/api/settings")).body).toEqual(res.body);
  });

  test("trim GitHub repositories and drop blank ones or ones listed twice in any case", async () => {
    h = await createHarness();
    const res = await h.put("/api/settings", {
      organization: "contoso",
      projects: ["Web"],
      repositories: [" octo/web ", "", "Octo/Web", "my-org/my.repo_2"],
      runLimit: 10,
      readyTag: "ready-for-agent",
      pollInterval: 5,
    });
    expect(res.body.repositories).toEqual(["octo/web", "my-org/my.repo_2"]);
  });

  test("reject a GitHub repository that isn't owner/repo on github.com", async () => {
    h = await createHarness();
    const malformed = ["octo", "octo/web/extra", "https://github.com/octo/web", "octo/", "/web", "oc to/web", "-octo/web", "octo/..", "octo/we b"];
    for (const repository of malformed) {
      const res = await h.put("/api/settings", { ...VALID, repositories: [repository] });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain(repository.trim());
    }
    for (const repositories of ["octo/web", [3], null]) {
      expect((await h.put("/api/settings", { ...VALID, repositories })).status).toBe(400);
    }
  });

  test("reject Settings with neither an organization nor a GitHub repository", async () => {
    h = await createHarness();
    const res = await h.put("/api/settings", { organization: " ", projects: [], repositories: [" "], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Enter an Azure DevOps organization, or at least one GitHub repository.");
  });

  test("reject a missing organization, a non-list of projects, a Run Limit that isn't a whole number of 1 or more, a missing or blank Ready Tag, or a Poll Interval that isn't a whole number of minutes, 1 or more, a Chime setting that isn't true or false, or a Chime Interval that isn't a whole number of minutes, 1 or more", async () => {
    h = await createHarness();
    const bodies = [
      { ...VALID, organization: "" },
      { ...VALID, projects: "Web" },
      {},
      ...[undefined, 0, -1, 2.5, "3", null].map(runLimit => ({ ...VALID, runLimit })),
      ...[undefined, "", "  ", 3, null, "a;b"].map(readyTag => ({ ...VALID, readyTag })),
      ...[undefined, 0, -1, 2.5, "3", null].map(pollInterval => ({ ...VALID, pollInterval })),
      ...["yes", 1, null].map(chime => ({ ...VALID, chime })),
      ...[0, -1, 2.5, "3", null].map(chimeInterval => ({ ...VALID, chimeInterval })),
    ];
    for (const body of bodies) {
      const res = await h.put("/api/settings", body);
      expect(res.status).toBe(400);
      expect(res.body.error).toBeString();
    }
    expect((await h.get("/api/settings")).body).toEqual({ organization: "", projects: [], repositories: [], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5, chime: true, chimeInterval: 2, creationCutoff: { kind: "all" }, unblockingStates: {} });
  });

  test("take a Custom Creation Cutoff, a calendar date up to today, and keep it across restarts", async () => {
    dir = mkdtempSync(join(tmpdir(), "cco-settings-"));
    const dbPath = join(dir, "app.sqlite");
    setSystemTime(new Date(2026, 9, 26, 23, 30)); // late on 26 Oct 2026, this machine's time
    h = await createHarness({ dbPath });
    expect((await h.put("/api/settings", { ...VALID, creationCutoff: { kind: "custom", date: "2026-10-26" } })).body.creationCutoff).toEqual({ kind: "custom", date: "2026-10-26" });
    expect((await h.put("/api/settings", { ...VALID, creationCutoff: { kind: "custom", date: "2026-03-01" } })).status).toBe(200);
    await h.close();

    h = await createHarness({ dbPath });
    expect((await h.get("/api/settings")).body.creationCutoff).toEqual({ kind: "custom", date: "2026-03-01" });
    expect((await h.put("/api/settings", { ...VALID, creationCutoff: { kind: "all" } })).body.creationCutoff).toEqual({ kind: "all" });
  });

  test("take a Creation Cutoff of the last 7, 30 or 90 days, and refuse any other day count", async () => {
    h = await createHarness();
    for (const days of ROLLING_DAYS) {
      const res = await h.put("/api/settings", { ...VALID, creationCutoff: { kind: "last", days } });
      expect(res.body.creationCutoff).toEqual({ kind: "last", days });
      expect((await h.get("/api/settings")).body.creationCutoff).toEqual({ kind: "last", days });
    }
    for (const days of [0, 1, 14, 60, 365, -7, 7.5, "7", null, undefined]) {
      const res = await h.put("/api/settings", { ...VALID, creationCutoff: { kind: "last", days } });
      expect(res.status, JSON.stringify(days)).toBe(400);
      expect(res.body.error).toBeString();
    }
    expect((await h.get("/api/settings")).body.creationCutoff).toEqual({ kind: "last", days: 90 });
  });

  test("read a missing Creation Cutoff as All time", async () => {
    h = await createHarness();
    const res = await h.put("/api/settings", VALID);
    expect(res.body.creationCutoff).toEqual({ kind: "all" });
    expect((await h.get("/api/settings")).body.creationCutoff).toEqual({ kind: "all" });
  });

  test("reject a Custom Creation Cutoff without a VALID date, or later than today in this machine's time zone", async () => {
    setSystemTime(new Date(2026, 9, 26, 23, 30));
    h = await createHarness();
    const cutoffs = [
      { kind: "custom" },
      ...["", "2026-02-30", "2026-13-01", "1 Mar 2026", "2026-3-1", "2026-03-01T00:00", 20260301, null].map(date => ({ kind: "custom", date })),
      { kind: "custom", date: "2026-10-27" },
      { kind: "since" },
      "all",
      null,
    ];
    for (const creationCutoff of cutoffs) {
      const res = await h.put("/api/settings", { ...VALID, creationCutoff });
      expect(res.status, JSON.stringify(creationCutoff)).toBe(400);
      expect(res.body.error).toBeString();
    }
    expect((await h.get("/api/settings")).body.creationCutoff).toEqual({ kind: "all" });
  });

  test("reject a body that isn't JSON", async () => {
    h = await createHarness();
    const res = await h.request("PUT", "/api/settings", "{not json", { raw: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeString();
  });
});
