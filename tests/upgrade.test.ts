import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "../src/server/db.ts";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness | undefined;
let dir: string | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A database, still open, upgraded only up to the migration that contains `marker`, holding `settings`. */
function databaseBefore(marker: string, settings: object) {
  dir = mkdtempSync(join(tmpdir(), "upgrade-"));
  const path = join(dir, "board.db");
  const db = new Database(path, { create: true, strict: true });
  const before = MIGRATIONS.findIndex(m => m.includes(marker));
  for (const migration of MIGRATIONS.slice(0, before)) db.exec(migration);
  db.exec(`PRAGMA user_version = ${before}`);
  db.query("INSERT INTO setting (key, value) VALUES ('ado', ?)").run(JSON.stringify(settings));
  return { path, db };
}

/**
 * A database from before Work Items had a Tracker: ADO organization fabrikam, with #7 in the Implement Bucket of the Web
 * Pipeline, its Run failed and its Sticky Notification on screen, and #8 in the Backlog, Lined Up for the Pipeline.
 */
function oldDatabase() {
  const { path, db } = databaseBefore("ADD COLUMN tracker", { organization: "fabrikam", projects: ["Web"], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5 });
  db.exec(`
    INSERT INTO work_item (id, title, type, state, tags, project, sprint, url) VALUES
      (7, 'Login page', 'User Story', 'Active', '[]', 'Web', 'Sprint 3', 'https://dev.azure.com/fabrikam/Web/_workitems/edit/7'),
      (8, 'Logout', 'Task', 'New', '[]', 'Web', NULL, 'https://dev.azure.com/fabrikam/Web/_workitems/edit/8');
    INSERT INTO repo_binding (id, project, repo, local_path, base_branch, worktree_root)
      VALUES (1, 'Web', 'web-app', '/nowhere/web-app', 'main', '/nowhere/worktrees');
    INSERT INTO pipeline (id, name, repo_binding_id) VALUES (1, 'Web', 1);
    INSERT INTO bucket (id, pipeline_id, position, name, prompt, state) VALUES
      (1, 1, 0, 'Implement', 'Implement {workItem}.', NULL),
      (2, 1, 1, 'Resolved', NULL, 'Resolved');
    INSERT INTO placement (work_item_id, bucket_id) VALUES (7, 1);
    INSERT INTO run (id, work_item_id, bucket_id, pipeline_name, bucket_name, prompt, status, started_at, ended_at, summary)
      VALUES (1, 7, 1, 'Web', 'Implement', 'Implement #7.', 'failed', '2026-10-01T09:00:00Z', '2026-10-01T09:05:00Z', 'It broke.');
    INSERT INTO lined_up (work_item_id, pipeline_id) VALUES (8, 1);
    INSERT INTO sticky_notification (work_item_id) VALUES (7);
  `);
  db.close();
  return path;
}

test("an existing database upgrades with everything on it intact, as ADO", async () => {
  h = await createHarness({ dbPath: oldDatabase() });

  const bindings = (await h.get("/api/repo-bindings")).body;
  expect(bindings).toMatchObject([{ id: 1, tracker: "ado", project: "Web", repo: "web-app" }]);

  const { pipelines } = (await h.get("/api/board")).body;
  expect(pipelines).toMatchObject([{ id: 1, name: "Web", tracker: "ado", repoBindingId: 1, buckets: [{ name: "Implement" }, { name: "Resolved" }] }]);
  expect(pipelines[0].buckets[0].workItems).toMatchObject([{ id: 7, tracker: "ado", number: 7, title: "Login page" }]);

  const { runs } = (await h.get("/api/work-items/7/runs")).body;
  expect(runs).toMatchObject([{ id: 1, status: "failed", bucketName: "Implement" }]);

  const backlog = async () => (await h!.get("/api/backlog")).body.workItems;
  expect(await backlog()).toMatchObject([{ id: 8, tracker: "ado", number: 8, title: "Logout", linedUp: { pipeline: "Web" } }]);

  // A refresh finds both again in their own organization, under the same ids, with #8 still Lined Up.
  h.ado.add(
    { id: 7, title: "Login page", type: "User Story", state: "Active", project: "Web", organization: "fabrikam" },
    { id: 8, title: "Logout v2", type: "Task", state: "New", project: "Web", organization: "fabrikam" },
  );
  expect((await h.post("/api/backlog/refresh")).status).toBe(200);
  expect(await backlog()).toMatchObject([{ id: 8, number: 8, title: "Logout v2", linedUp: { pipeline: "Web" } }]);
  expect((await h.get("/api/board")).body.pipelines[0].buckets[0].workItems).toMatchObject([{ id: 7, number: 7 }]);

  // Moving #7 on sets its state in its organization, and closes its Sticky Notification.
  const sse = await h.events();
  expect((await h.put("/api/work-items/7/placement", { bucketId: 2 })).status).toBe(200);
  expect(h.ado.stateChanges()).toEqual([["fabrikam", 7, "Resolved"]]);
  expect((await sse.next("notification.cleared")).data).toEqual({ tag: "work-item-7" });
  sse.close();
});

test("a Work Item cached before the board knew creation dates shows whatever the Creation Cutoff, until ADO is next checked", async () => {
  const settings = { organization: "contoso", projects: ["Web"], runLimit: 10, readyTag: "ready-for-agent", pollInterval: 5, creationCutoff: { kind: "custom", date: "2026-03-01" } };
  const { path, db } = databaseBefore("ADD COLUMN created_at", settings);
  db.exec(`INSERT INTO work_item (id, tracker, scope, number, title, type, state, tags, project, sprint, url)
    VALUES (7, 'ado', 'contoso', 7, 'Old story', 'Task', 'Active', '[]', 'Web', NULL, 'https://dev.azure.com/contoso/Web/_workitems/edit/7')`);
  db.close();
  h = await createHarness({ dbPath: path });
  h.ado.add({ id: 7, title: "Old story", type: "Task", state: "Active", project: "Web", createdAt: new Date(2025, 0, 1).toISOString() });

  expect((await h.get("/api/backlog")).body.workItems).toMatchObject([{ id: 7, title: "Old story" }]);

  await h.post("/api/backlog/refresh");
  expect((await h.get("/api/backlog")).body.workItems).toEqual([]);
});
