import { afterEach, describe, expect, test } from "bun:test";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
afterEach(async () => {
  await h?.close();
});

type Listed = { id: number; project: string; number: number; predecessors: unknown[] };

const backlog = async () => (await h.get("/api/backlog")).body.workItems as Listed[];
/** The Backlog Work Item for issue `number` in `repo`. */
const workItem = async (repo: string, number: number) => (await backlog()).find(w => w.project === repo && w.number === number)!;
const url = (repo: string, number: number) => `https://github.com/${repo}/issues/${number}`;

/** GitHub only: the repositories, refreshed once. */
async function configureGitHub(repositories: string[]) {
  await h.configure([], { organization: "", repositories });
  await h.post("/api/backlog/refresh");
}

describe("A GitHub Work Item's Children", () => {
  test("are its sub-issues with their State, whoever they're assigned to and whatever their repository, in GitHub's order", async () => {
    h = await createHarness();
    const parent = { repo: "octo/web", number: 10 };
    h.github.add(
      { repo: "octo/web", number: 10, title: "Checkout", issueType: "Feature" },
      { repo: "octo/web", number: 31, title: "Card form", parent, assignees: ["hubot"], issueType: "Task" },
      { repo: "octo/api", number: 5, title: "Payments API", parent, assignees: [] },
      { repo: "octo/web", number: 32, title: "Receipt", parent, state: "closed" },
      { repo: "octo/web", number: 33, title: "Apple Pay", parent, state: "closed", stateReason: "not_planned" },
      { repo: "octo/web", number: 41, title: "Grandchild", parent: { repo: "octo/web", number: 31 } },
      { repo: "octo/web", number: 20, title: "Free-standing" },
    );
    await configureGitHub(["octo/web"]);

    const res = await h.get(`/api/work-items/${(await workItem("octo/web", 10)).id}/children`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      children: [
        { id: 31, title: "Card form", type: "Task", state: "Open", closed: false, url: url("octo/web", 31) },
        { id: 5, title: "Payments API", type: "Issue", state: "Open", closed: false, url: url("octo/api", 5) },
        { id: 32, title: "Receipt", type: "Issue", state: "Closed", closed: true, url: url("octo/web", 32) },
        { id: 33, title: "Apple Pay", type: "Issue", state: "Closed", closed: true, url: url("octo/web", 33) },
      ],
      summary: { total: 4, closed: 2 },
    });
    expect((await h.get(`/api/work-items/${(await workItem("octo/web", 20)).id}/children`)).body).toEqual({ children: [], summary: { total: 0, closed: 0 } });
  });

  test("are none where the repository has no sub-issues", async () => {
    h = await createHarness();
    h.github.add({ repo: "octo/web", number: 10, title: "Checkout" }, { repo: "octo/web", number: 31, title: "Card form", parent: { repo: "octo/web", number: 10 } });
    h.github.disableSubIssues("octo/web");
    await configureGitHub(["octo/web"]);

    const res = await h.get(`/api/work-items/${(await workItem("octo/web", 10)).id}/children`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ children: [], summary: { total: 0, closed: 0 } });
  });
});

describe("A GitHub Work Item's Predecessors", () => {
  test("are the open issues it's blocked by, whatever their repository or assignee, and never on the board themselves", async () => {
    h = await createHarness();
    h.github.add(
      {
        repo: "octo/web", number: 1, title: "Checkout",
        blockedBy: [{ repo: "octo/web", number: 2 }, { repo: "octo/api", number: 7 }, { repo: "octo/web", number: 3 }],
      },
      { repo: "octo/web", number: 2, title: "Card schema", assignees: ["hubot"] },
      { repo: "octo/api", number: 7, title: "Payments API" },
      { repo: "octo/web", number: 3, title: "Done already", state: "closed" },
      { repo: "octo/web", number: 4, title: "Free-standing" },
    );
    await configureGitHub(["octo/web"]);

    expect((await workItem("octo/web", 1)).predecessors).toEqual([
      { id: 2, title: "Card schema", url: url("octo/web", 2) },
      { id: 7, title: "Payments API", url: url("octo/api", 7) },
    ]);
    expect((await workItem("octo/web", 4)).predecessors).toEqual([]);
    expect((await backlog()).map(w => `${w.project}#${w.number}`).sort()).toEqual(["octo/web#1", "octo/web#4"]);
  });

  test("keep it Blocked while any is open; closing them, as completed or not planned, ends it", async () => {
    h = await createHarness();
    h.github.add(
      { repo: "octo/web", number: 1, title: "Checkout", blockedBy: [{ repo: "octo/web", number: 2 }, { repo: "octo/api", number: 7 }] },
      { repo: "octo/web", number: 2, title: "Card schema", assignees: ["hubot"] },
      { repo: "octo/api", number: 7, title: "Payments API", assignees: ["hubot"] },
    );
    await configureGitHub(["octo/web"]);

    h.github.update("octo/web", 2, { state: "closed", stateReason: "completed" });
    await h.post("/api/backlog/refresh");
    expect((await workItem("octo/web", 1)).predecessors).toEqual([{ id: 7, title: "Payments API", url: url("octo/api", 7) }]);

    h.github.update("octo/api", 7, { state: "closed", stateReason: "not_planned" });
    await h.post("/api/backlog/refresh");
    expect((await workItem("octo/web", 1)).predecessors).toEqual([]);
  });

  test("are none where the repository has no issue dependencies, and the listing still succeeds", async () => {
    h = await createHarness();
    h.github.add({ repo: "octo/web", number: 1, title: "Checkout", blockedBy: [{ repo: "octo/web", number: 2 }] }, { repo: "octo/web", number: 2, title: "Card schema" });
    h.github.disableDependencies("octo/web");
    await h.configure([], { organization: "", repositories: ["octo/web"] });

    const refreshed = await h.post("/api/backlog/refresh");

    expect(refreshed.status).toBe(200);
    expect(refreshed.body.count).toBe(2);
    expect((await workItem("octo/web", 1)).predecessors).toEqual([]);
  });
});
