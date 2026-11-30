import { afterEach, describe, expect, test } from "bun:test";
import { createHarness, type Harness } from "./support/harness.ts";

let h: Harness;
afterEach(async () => await h?.close());

const backlogIds = async (query = "") => (await h.get(`/api/backlog${query}`)).body.workItems.map((w: { id: number }) => w.id);

/** ADO Work Items whose ids don't follow their creation, refreshed into the Backlog. */
async function setUp() {
  h = await createHarness();
  h.ado.add(
    { id: 1, title: "Middle", type: "Task", state: "Active", project: "Web", createdAt: "2026-05-01T09:00:00.000Z" },
    { id: 2, title: "Oldest", type: "Task", state: "Active", project: "Web", createdAt: "2026-01-01T09:00:00.000Z" },
    { id: 3, title: "Newest", type: "Bug", state: "Active", project: "Web", createdAt: "2026-09-01T09:00:00.000Z" },
    { id: 4, title: "Same moment as Middle", type: "Bug", state: "Active", project: "Web", createdAt: "2026-05-01T09:00:00.000Z" },
  );
  await h.configure(["Web"]);
  await h.post("/api/backlog/refresh");
}

describe("The Backlog order", () => {
  test("lists oldest first unless asked otherwise, by creation in the Tracker and then by id", async () => {
    await setUp();
    expect(await backlogIds()).toEqual([2, 1, 4, 3]);
    expect(await backlogIds("?order=oldest")).toEqual([2, 1, 4, 3]);
    expect(await backlogIds("?order=sideways")).toEqual([2, 1, 4, 3]);
  });

  test("newest first reverses it", async () => {
    await setUp();
    expect(await backlogIds("?order=newest")).toEqual([3, 4, 1, 2]);
  });

  test("applies after the filter, which it never changes", async () => {
    await setUp();
    const { body } = await h.get("/api/backlog?order=newest&types=Bug");
    expect(body.workItems.map((w: { id: number }) => w.id)).toEqual([3, 4]);
    expect(body.filter).not.toHaveProperty("order");
  });
});
