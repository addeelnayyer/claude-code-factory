import { describe, expect, test } from "bun:test";
import type { BoardWorkItem, Bucket, Pipeline, RunBrief, RunStatus } from "../src/web/api.ts";
import { remember, rememberCollapsed, restore, restoreCollapsed, showPipelines } from "../src/web/pipeline-view.ts";
import { memoryStorage, storageWith, throwing } from "./support/storage.ts";

let nextId = 1;

function run(status: RunStatus, dismissed = false): RunBrief {
  return { id: nextId++, status, lastLine: null, approvals: [], question: null, dirty: false, dismissed };
}

function workItem(run: RunBrief | null, extra: Partial<BoardWorkItem> = {}): BoardWorkItem {
  const id = nextId++;
  return { id, number: id, run, cleaningUp: false, outOfScope: false, inbox: null, ...extra } as BoardWorkItem;
}

function prompt(...workItems: BoardWorkItem[]): Bucket {
  return { id: nextId++, name: "Prompt", workItems, kind: "prompt", prompt: "Do {workItem}", allowlist: [], review: null, model: null, effort: null, postResult: false };
}

function status(...workItems: BoardWorkItem[]): Bucket {
  return { id: nextId++, name: "Status", workItems, kind: "status", state: "Done" };
}

function pipeline(name: string, ...buckets: Bucket[]): Pipeline {
  return { id: nextId++, name, repoBindingId: 1, tracker: "github", project: "o/r", repo: "o/r", baseBranch: "main", buckets };
}

const names = (pipelines: Pipeline[]) => pipelines.map(p => p.name);

/** Whether `p` is shown with Work in Progress only on. */
const isShown = (p: Pipeline) => showPipelines([p], true).shown.length === 1;

describe("pipeline view", () => {
  test("off shows every Pipeline and hides none", () => {
    const pipelines = [pipeline("A", prompt()), pipeline("B"), pipeline("C", prompt(workItem(null)))];
    expect(showPipelines(pipelines, false)).toEqual({ shown: pipelines, hidden: 0 });
  });

  test("on hides Pipelines with no Work Items, keeping order, and counts them", () => {
    const pipelines = [
      pipeline("A", prompt(), prompt(workItem(run("running")))),
      pipeline("B", prompt(), status()),
      pipeline("C"),
      pipeline("D", status(workItem(null))),
    ];
    const { shown, hidden } = showPipelines(pipelines, true);
    expect(names(shown)).toEqual(["A", "D"]);
    expect(hidden).toBe(2);
  });

  test("a Work Item counts in any Run status, in any Bucket", () => {
    const statuses: RunStatus[] = ["queued", "running", "awaiting_approval", "awaiting_answer", "finished", "failed", "interrupted", "stopped"];
    for (const s of statuses) {
      expect(isShown(pipeline(s, prompt(workItem(run(s))), prompt()))).toBe(true);
      expect(isShown(pipeline(s, prompt(), prompt(workItem(run(s)))))).toBe(true);
    }
  });

  test("a Work Item counts with no Run, in a Status Bucket or before its Run starts", () => {
    expect(isShown(pipeline("A", prompt(), status(workItem(null))))).toBe(true);
    expect(isShown(pipeline("A", prompt(workItem(null)), status()))).toBe(true);
  });

  test("an out-of-scope Work Item counts", () => {
    expect(isShown(pipeline("A", prompt(workItem(run("finished"), { outOfScope: true })), prompt()))).toBe(true);
  });

  test("a Work Item finished in the last Bucket counts until it is Dismissed", () => {
    expect(isShown(pipeline("A", prompt(), prompt(workItem(run("finished")))))).toBe(true);
    expect(isShown(pipeline("A", prompt(), prompt(workItem(run("finished", true)))))).toBe(false);
  });

  test("a Pipeline holding only Dismissed Work Items is hidden, but any other Work Item shows it", () => {
    const dismissed = () => workItem(run("finished", true));
    expect(isShown(pipeline("A", prompt(), prompt(dismissed(), dismissed())))).toBe(false);
    expect(isShown(pipeline("A", prompt(workItem(null)), prompt(dismissed())))).toBe(true);
  });

  test("a Dismissed Work Item with a newer Run counts again", () => {
    // The board sends only the latest Run, so a newer Run replaces the Dismissed one.
    for (const s of ["queued", "running", "failed", "finished"] as const) expect(isShown(pipeline("A", prompt(workItem(run(s)))))).toBe(true);
  });

  test("a Dismissed Run outside the last Bucket counts", () => {
    // Its Bucket stopped being the last when a Bucket was added after it, so it is out of the Inbox no longer.
    expect(isShown(pipeline("A", prompt(workItem(run("finished", true), { inbox: "ready_to_advance" })), prompt()))).toBe(true);
  });

  test("Lined Up Work Items don't count, as they are still in the Backlog", () => {
    // Lined Up Work Items aren't in any Bucket, so a Pipeline with only them has empty Buckets.
    expect(showPipelines([pipeline("A", prompt(), prompt())], true)).toEqual({ shown: [], hidden: 1 });
    expect(showPipelines([], true)).toEqual({ shown: [], hidden: 0 });
  });
});

describe("kept shown Pipelines", () => {
  const idle = () => pipeline("Idle", prompt());
  const busy = () => pipeline("Busy", prompt(workItem(null)));

  test("on shows a kept Pipeline that isn't Work in Progress, in its place, and doesn't count it hidden", () => {
    const pipelines = [busy(), idle(), idle()];
    const { shown, hidden } = showPipelines(pipelines, true, new Set([pipelines[1]!.id]));
    expect(shown).toEqual([pipelines[0]!, pipelines[1]!]);
    expect(hidden).toBe(1);
  });

  test("keeping a Work in Progress Pipeline changes nothing", () => {
    const pipelines = [busy(), idle()];
    expect(showPipelines(pipelines, true, new Set([pipelines[0]!.id]))).toEqual(showPipelines(pipelines, true));
  });

  test("off shows every Pipeline whether kept or not", () => {
    const pipelines = [busy(), idle()];
    expect(showPipelines(pipelines, false, new Set([pipelines[1]!.id]))).toEqual({ shown: pipelines, hidden: 0 });
  });

  test("a kept id with no Pipeline, e.g. one since deleted, is ignored", () => {
    const pipelines = [busy(), idle()];
    expect(showPipelines(pipelines, true, new Set([-1]))).toEqual({ shown: [pipelines[0]!], hidden: 1 });
  });
});

describe("work in progress toggle", () => {
  test("nothing saved restores off", () => {
    expect(restore(memoryStorage())).toBe(false);
  });

  test("on and off survive a round trip", () => {
    const storage = memoryStorage();
    remember(storage, true);
    expect(restore(storage)).toBe(true);
    remember(storage, false);
    expect(restore(storage)).toBe(false);
  });

  test("an unparseable or ill-typed value restores off", () => {
    for (const raw of ["{not json", "null", "1", '"true"', "{}", "[]", "[true]"]) expect(restore(storageWith(raw))).toBe(false);
  });

  test("storage that throws on read restores off", () => {
    expect(restore(throwing)).toBe(false);
  });

  test("storage that throws on write is ignored", () => {
    expect(() => remember(throwing, true)).not.toThrow();
  });
});

describe("collapsed Pipelines", () => {
  test("nothing saved shows every Pipeline expanded", () => {
    expect(restoreCollapsed(memoryStorage()).size).toBe(0);
  });

  test("a collapsed Pipeline stays collapsed after a reload, and expanding it again is remembered too", () => {
    const storage = memoryStorage();
    rememberCollapsed(storage, new Set([3, 7]));
    expect([...restoreCollapsed(storage)].sort()).toEqual([3, 7]);
    rememberCollapsed(storage, new Set([7]));
    expect([...restoreCollapsed(storage)]).toEqual([7]);
  });

  test("an unparseable or ill-typed value shows every Pipeline expanded", () => {
    for (const raw of ["{not json", "null", "1", '"3"', "{}", "true"]) expect(restoreCollapsed(storageWith(raw)).size).toBe(0);
  });

  test("ids that aren't whole numbers are dropped", () => {
    expect([...restoreCollapsed(storageWith('[4, "x", null, 5.5, 6]'))]).toEqual([4, 6]);
  });

  test("with storage unavailable, every Pipeline is shown expanded and collapsing one doesn't throw", () => {
    expect(restoreCollapsed(throwing).size).toBe(0);
    expect(() => rememberCollapsed(throwing, new Set([1]))).not.toThrow();
  });
});
