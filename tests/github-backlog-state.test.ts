import { afterEach, describe, expect, test } from "bun:test";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const ALLOWED_STATES = [
  { name: "Open", closed: false },
  { name: "Closed as completed", closed: true },
  { name: "Closed as not planned", closed: true },
];

/** GitHub only: octo/web with a Bug (#12) and a typeless issue (#13) in the Backlog. Answers each one's board id. */
async function setUp() {
  h = await createHarness();
  h.github.add({ repo: "octo/web", number: 12, title: "Crash on save", issueType: "Bug" }, { repo: "octo/web", number: 13, title: "Docs" });
  await h.configure([], { organization: "", repositories: ["octo/web"] });
  await h.post("/api/backlog/refresh");
  const items = (await h.get("/api/backlog")).body.workItems as { id: number; number: number }[];
  return { bug: items.find(w => w.number === 12)!.id, issue: items.find(w => w.number === 13)!.id };
}

const backlogNumbers = async () => ((await h.get("/api/backlog")).body.workItems as { number: number }[]).map(w => w.number);
const setState = (id: number, state: string) => h.put(`/api/work-items/${id}/state`, { state });

describe("A GitHub Work Item's allowed States", () => {
  test("are open, closed as completed and closed as not planned, whatever its type", async () => {
    const { bug, issue } = await setUp();

    expect((await h.get(`/api/work-items/${bug}/states`)).body).toEqual({ states: ALLOWED_STATES });
    expect((await h.get(`/api/work-items/${issue}/states`)).body).toEqual({ states: ALLOWED_STATES });
  });
});

describe("Changing a Backlog GitHub Work Item's State", () => {
  test("to closed as completed closes the issue with that reason and takes it out of the Backlog", async () => {
    const { bug } = await setUp();

    const res = await setState(bug, "Closed as completed");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ state: "Closed as completed", leftBacklog: true });
    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "closed", reason: "completed" }]);
    expect(h.github.issue("octo/web", 12)).toMatchObject({ state: "closed", stateReason: "completed" });
    expect(await backlogNumbers()).toEqual([13]);
  });

  test("to closed as not planned closes the issue with that reason", async () => {
    const { issue } = await setUp();

    const res = await setState(issue, "Closed as not planned");

    expect(res.status).toBe(200);
    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 13, state: "closed", reason: "not_planned" }]);
    expect(await backlogNumbers()).toEqual([12]);
  });

  test("to open, its current State, writes nothing", async () => {
    const { bug } = await setUp();

    const res = await setState(bug, "Open");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ state: "Open", leftBacklog: false });
    expect(h.github.stateWrites).toEqual([]);
    expect(await backlogNumbers()).toEqual([12, 13]);
  });

  test("to open reopens an issue closed in GitHub since the last refresh", async () => {
    const { bug } = await setUp();
    h.github.update("octo/web", 12, { state: "closed", stateReason: "not_planned" });

    const res = await setState(bug, "Open");

    expect(res.status).toBe(200);
    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "open", reason: null }]);
    expect(h.github.issue("octo/web", 12)).toMatchObject({ state: "open", stateReason: "reopened" });
  });

  test("to open writes nothing for an issue reopened in GitHub since the last refresh", async () => {
    const { bug } = await setUp();
    h.github.update("octo/web", 12, { state: "open", stateReason: "reopened" });

    expect((await setState(bug, "Open")).status).toBe(200);
    expect(h.github.stateWrites).toEqual([]);
  });

  test("to the closed State an issue is already in since the last refresh writes nothing", async () => {
    const { bug } = await setUp();
    h.github.update("octo/web", 12, { state: "closed", stateReason: "completed" });

    const res = await setState(bug, "Closed as completed");

    expect(res.status).toBe(200);
    expect(h.github.stateWrites).toEqual([]);
    expect(await backlogNumbers()).toEqual([13]);
  });

  test("to a State GitHub doesn't have is refused without writing to GitHub", async () => {
    const { bug } = await setUp();

    const res = await setState(bug, "Active");

    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Active");
    expect(h.github.calls.filter(c => c.method === "setState")).toEqual([]);
  });

  test("returns GitHub's reason when GitHub refuses, and leaves the Work Item as it was", async () => {
    const { bug } = await setUp();
    h.github.failStateWriteWith("Must have admin rights to Repository.");

    const res = await setState(bug, "Closed as not planned");

    expect(res.status).toBe(502);
    expect(res.body.error).toBe("Must have admin rights to Repository.");
    expect(h.github.issue("octo/web", 12).state ?? "open").toBe("open");
    const item = ((await h.get("/api/backlog")).body.workItems as { number: number; state: string }[]).find(w => w.number === 12);
    expect(item?.state).toBe("Open");
  });

  test("goes to GitHub, never to ADO, on a board with both", async () => {
    h = await createHarness();
    h.ado.add({ id: 12, title: "ADO twelve", type: "Task", state: "Active", project: "Web" });
    h.github.add({ repo: "octo/web", number: 12, title: "GitHub twelve" });
    await h.configure(["Web"], { repositories: ["octo/web"] });
    await h.post("/api/backlog/refresh");
    const items = (await h.get("/api/backlog")).body.workItems as { id: number; tracker: string }[];
    const github = items.find(w => w.tracker === "github")!.id;

    expect((await setState(github, "Closed as completed")).status).toBe(200);

    expect(h.ado.stateWrites).toEqual([]);
    expect(h.github.stateWrites).toEqual([{ repo: "octo/web", number: 12, state: "closed", reason: "completed" }]);
    expect(((await h.get("/api/backlog")).body.workItems as { tracker: string }[]).map(w => w.tracker)).toEqual(["ado"]);
  });
});
