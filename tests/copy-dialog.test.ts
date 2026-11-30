import { describe, expect, test } from "bun:test";
import { copyBlocked, prefillStates, startCopy, unpickedStates } from "../src/web/copy-dialog.ts";

const features = { name: "Features", repoBindingId: 1, buckets: [{ id: 1, name: "Analyze", kind: "prompt" as const }] };
const withStatus = {
  ...features,
  buckets: [
    { id: 1, name: "Analyze", kind: "prompt" as const },
    { id: 2, name: "Doing", kind: "status" as const, state: "Active" },
    { id: 3, name: "Done", kind: "status" as const, state: "closed" },
  ],
};
const scrum = ["New", "Committed", "Closed"].map(name => ({ name, warning: null }));
const read = { states: scrum };

describe("Copy dialog", () => {
  test("starts with the name \"<original> (copy)\", onto the original's own Repo Binding, with no State picked", () => {
    expect(startCopy(features)).toEqual({ name: "Features (copy)", repoBindingId: 1, states: {} });
  });

  test("allows confirming with any name that isn't blank", () => {
    expect(copyBlocked(features, { name: "Features (copy)", repoBindingId: 1, states: {} }, null)).toBeNull();
    expect(copyBlocked(features, { name: " Fixes ", repoBindingId: 2, states: {} }, null)).toBeNull();
  });

  test("blocks confirming without a name, saying why, as creating a Pipeline does", () => {
    expect(copyBlocked(features, { name: "", repoBindingId: 1, states: {} }, null)).toBe("Enter a name for the Pipeline.");
    expect(copyBlocked(features, { name: "   ", repoBindingId: 1, states: {} }, null)).toBe("Enter a name for the Pipeline.");
  });

  test("pre-fills each Status Bucket with the copy's State of the same name, case-insensitively, as the project spells it", () => {
    expect(prefillStates(withStatus, scrum)).toEqual({ 3: "Closed" });
    expect(prefillStates(withStatus, ["Active", "Closed"].map(name => ({ name, warning: null })))).toEqual({ 2: "Active", 3: "Closed" });
    expect(prefillStates(features, scrum)).toEqual({});
  });

  test("marks the Status Buckets still needing a State", () => {
    expect(unpickedStates(withStatus, { 3: "Closed" }).map(b => b.name)).toEqual(["Doing"]);
    expect(unpickedStates(withStatus, {}).map(b => b.name)).toEqual(["Doing", "Done"]);
    expect(unpickedStates(withStatus, { 2: "Committed", 3: "Closed" })).toEqual([]);
  });

  test("blocks confirming until every Status Bucket has a State, saying which need one, as the server does", () => {
    const form = { name: "Fixes", repoBindingId: 2 };
    expect(copyBlocked(withStatus, { ...form, states: { 3: "Closed" } }, read)).toBe("Pick a State for Doing.");
    expect(copyBlocked(withStatus, { ...form, states: {} }, read)).toBe("Pick a State for Doing and Done.");
    expect(copyBlocked(withStatus, { ...form, states: { 2: "Committed", 3: "Closed" } }, read)).toBeNull();
  });

  test("blocks confirming while the copy's States load, or when they can't be read, saying why", () => {
    const form = { name: "Fixes", repoBindingId: 2, states: { 2: "Committed", 3: "Closed" } };
    expect(copyBlocked(withStatus, form, null)).toBe("Loading the States of the copy's project…");
    expect(copyBlocked(withStatus, form, { error: "Couldn't reach Azure DevOps: offline" })).toBe(
      "The copy's States can't be read, so its Status Buckets can't be set: Couldn't reach Azure DevOps: offline",
    );
    expect(copyBlocked(features, { ...form, states: {} }, { error: "Couldn't reach Azure DevOps: offline" })).toBeNull();
  });
});
