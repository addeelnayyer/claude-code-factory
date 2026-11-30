import { describe, expect, test } from "bun:test";
import { isActive, remember, rememberOrder, restore, restoreOrder } from "../src/web/backlog-filter.ts";
import { memoryStorage, storageWith, throwing } from "./support/storage.ts";

describe("backlog filter", () => {
  test("nothing saved restores an empty filter", () => {
    expect(restore(memoryStorage())).toEqual({});
  });

  test("every field survives a round trip", () => {
    const storage = memoryStorage();
    const filter = { q: "login", types: ["Bug", "Task"], project: "Web", tag: "ux", sprint: "Sprint 4", state: ["Active", "New"], linedUp: "Features" };
    remember(storage, filter);
    expect(restore(storage)).toEqual(filter);
  });

  test("blank values are stored as absent", () => {
    const storage = memoryStorage();
    remember(storage, { q: "", types: ["Bug"], tag: "", state: [] });
    expect(restore(storage)).toEqual({ types: ["Bug"] });
    expect(JSON.parse([...storage.items.values()][0]!)).toEqual({ types: ["Bug"] });
  });

  test("clearing a filter overwrites what was remembered", () => {
    const storage = memoryStorage();
    remember(storage, { types: ["Bug"], state: ["Active"] });
    remember(storage, { types: undefined, state: undefined });
    expect(restore(storage)).toEqual({});
  });

  test("an unparseable value restores an empty filter", () => {
    expect(restore(storageWith("{not json"))).toEqual({});
  });

  test("a value of the wrong shape restores an empty filter", () => {
    for (const raw of ["null", "42", '"Bug"', "[]", '["Bug"]', "true"]) expect(restore(storageWith(raw))).toEqual({});
  });

  test("ill-typed fields are discarded one by one", () => {
    const raw = JSON.stringify({ q: 7, types: ["Bug"], project: null, tag: ["ux"], sprint: "", state: "Active", extra: "x" });
    expect(restore(storageWith(raw))).toEqual({ types: ["Bug"] });
    expect(restore(storageWith(JSON.stringify({ state: [], types: {} })))).toEqual({});
    expect(restore(storageWith(JSON.stringify({ state: ["Active", "New"] })))).toEqual({ state: ["Active", "New"] });
  });

  test("blank and ill-typed entries of a list are discarded one by one", () => {
    const raw = JSON.stringify({ types: ["Bug", "", 3, null, "Task"], state: ["Active", 3, ""] });
    expect(restore(storageWith(raw))).toEqual({ types: ["Bug", "Task"], state: ["Active"] });
    expect(restore(storageWith(JSON.stringify({ types: ["", 3] })))).toEqual({});
  });

  test("a single type remembered before types could be several restores as a one-type list", () => {
    expect(restore(storageWith(JSON.stringify({ type: "Bug", tag: "ux" })))).toEqual({ types: ["Bug"], tag: "ux" });
    expect(restore(storageWith(JSON.stringify({ type: "" })))).toEqual({});
    expect(restore(storageWith(JSON.stringify({ type: "Bug", types: ["Task"] })))).toEqual({ types: ["Task"] });
  });

  test("storage that throws on read restores an empty filter", () => {
    expect(restore(throwing)).toEqual({});
  });

  test("storage that throws on write is ignored", () => {
    expect(() => remember(throwing, { types: ["Bug"] })).not.toThrow();
  });

  test("a filter is active when any field narrows the Backlog", () => {
    expect(isActive({})).toBe(false);
    expect(isActive({ q: "", types: [], state: [] })).toBe(false);
    expect(isActive({ q: "login" })).toBe(true);
    expect(isActive({ types: ["Bug"] })).toBe(true);
    expect(isActive({ project: "Web" })).toBe(true);
    expect(isActive({ tag: "ux" })).toBe(true);
    expect(isActive({ sprint: "Sprint 4" })).toBe(true);
    expect(isActive({ state: ["Active"] })).toBe(true);
  });
});

describe("The remembered Backlog order", () => {
  test("is oldest first when nothing, or nothing it knows, is saved, or storage throws", () => {
    expect(restoreOrder(memoryStorage())).toBe("oldest");
    expect(restoreOrder(storageWith("sideways"))).toBe("oldest");
    expect(restoreOrder(throwing)).toBe("oldest");
  });

  test("survives a round trip", () => {
    const storage = memoryStorage();
    rememberOrder(storage, "newest");
    expect(restoreOrder(storage)).toBe("newest");
    rememberOrder(storage, "oldest");
    expect(restoreOrder(storage)).toBe("oldest");
  });

  test("storage that throws on write is ignored", () => {
    expect(() => rememberOrder(throwing, "newest")).not.toThrow();
  });
});
