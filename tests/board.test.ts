import { describe, expect, test } from "bun:test";
import {
  blockedMoveQuestion,
  checkBucketEmpty,
  checkMove,
  checkPipelineDeletion,
  checkPrompt,
  checkPromptChange,
  checkRetry,
  projectStates,
  renderPrompt,
  type AllowlistReview,
  type Pipeline,
  type RunStatus,
} from "../src/server/board.ts";

describe("Board move rules", () => {
  test("a Work Item from the Backlog can enter the Pipeline's first Bucket", () => {
    const board = [pipeline(1, "Web", [bucket(10), bucket(11)])];
    expect(checkMove(board, item(5, "Web"), 10)).toBeNull();
  });

  test("a Work Item from the Backlog can't skip the first Bucket", () => {
    const board = [pipeline(1, "Web", [bucket(10), bucket(11)])];
    expect(checkMove(board, item(5, "Web"), 11)).toBe("Work Items enter P1 at its first Bucket, B10.");
  });

  test("a Work Item in a Pipeline moves only to the next Bucket", () => {
    const board = [pipeline(1, "Web", [bucket(10), bucket(11, { items: [5] }), bucket(12), bucket(13)])];
    expect(checkMove(board, item(5, "Web"), 12)).toBeNull();
    expect(checkMove(board, item(5, "Web"), 13)).toBe("#5 can only move to the next Bucket, B12.");
    expect(checkMove(board, item(5, "Web"), 10)).toBe("#5 can only move to the next Bucket, B12.");
    expect(checkMove(board, item(5, "Web"), 11)).toBe("#5 is already in B11.");
  });

  test("a Work Item in the last Bucket has nowhere further to go", () => {
    const board = [pipeline(1, "Web", [bucket(10), bucket(11, { items: [5] })])];
    expect(checkMove(board, item(5, "Web"), 10)).toBe("#5 is in P1's last Bucket, so it can't move further.");
  });

  test("a Work Item from a different ADO project than the Pipeline's is blocked", () => {
    const board = [pipeline(1, "Web", [bucket(10)])];
    expect(checkMove(board, item(5, "Api"), 10)).toBe("#5 is in the Api project, but P1 works in Web.");
    expect(checkMove(board, item(5, "web"), 10)).toBeNull(); // ADO names are case-insensitive
  });

  test("a Work Item already in another Pipeline is blocked", () => {
    const board = [pipeline(1, "Web", [bucket(10)]), pipeline(2, "Web", [bucket(20, { items: [5] }), bucket(21)])];
    expect(checkMove(board, item(5, "Web"), 10)).toBe("#5 is already in P2. A Work Item can be in only one Pipeline.");
  });

  test("a Bucket without a Prompt accepts no Work Items", () => {
    const board = [pipeline(1, "Web", [bucket(10, { prompt: null })])];
    expect(checkMove(board, item(5, "Web"), 10)).toBe("B10 has no Prompt yet. Write one to enable it.");
  });

  test("a Bucket whose Allowlist awaits review for its Prompt accepts no Work Items, nor Retries", () => {
    const proposing = [pipeline(1, "Web", [bucket(10, { review: { status: "proposing" } })])];
    expect(checkMove(proposing, item(5, "Web"), 10)).toBe("Claude is still proposing an Allowlist for B10's Prompt. Review it to enable the Bucket.");
    const proposed = [pipeline(1, "Web", [bucket(10, { review: { status: "proposed", entries: [] }, items: [5], run: "failed" })])];
    expect(checkRetry(proposed, 5)).toBe("B10's Allowlist hasn't been reviewed for its Prompt. Review it to enable the Bucket.");
  });

  test("a Status Bucket accepts Work Items by the same rules, without a Prompt", () => {
    const board = [pipeline(1, "Web", [bucket(10, { items: [5] }), statusBucket(11, "Closed"), statusBucket(12, "Done")])];
    expect(checkMove(board, item(5, "Web"), 11)).toBeNull();
    expect(checkMove(board, item(5, "Web"), 12)).toBe("#5 can only move to the next Bucket, B11.");
    expect(checkMove(board, item(6, "Web"), 11)).toBe("Work Items enter P1 at its first Bucket, B10.");
  });

  test("a Work Item with an active Run can't move until it ends", () => {
    const board = (status: RunStatus) => [pipeline(1, "Web", [bucket(10, { items: [5], run: status }), bucket(11)])];
    expect(checkMove(board("running"), item(5, "Web"), 11)).toBe("#5 has a Run in progress in B10. Wait for it to end.");
    expect(checkMove(board("awaiting_approval"), item(5, "Web"), 11)).toBe("#5 has a Run in progress in B10. Wait for it to end.");
    expect(checkMove(board("finished"), item(5, "Web"), 11)).toBeNull();
    expect(checkMove(board("failed"), item(5, "Web"), 11)).toBeNull();
  });

  test("a Work Item whose stopped Run left uncommitted changes can't move or Retry until they're resolved", () => {
    const board = (dirty: boolean) => [pipeline(1, "Web", [bucket(10, { items: [5], run: "stopped", dirty }), bucket(11)])];
    const locked = "#5 has uncommitted changes from its stopped Run in B10. Discard them or commit them as WIP first.";
    expect(checkMove(board(true), item(5, "Web"), 11)).toBe(locked);
    expect(checkRetry(board(true), 5)).toBe(locked);
    expect(checkMove(board(false), item(5, "Web"), 11)).toBeNull();
    expect(checkRetry(board(false), 5)).toBeNull();
  });

  test("a Bucket that doesn't exist is reported", () => {
    expect(checkMove([], item(5, "Web"), 10)).toBe("That Bucket doesn't exist.");
  });
});

describe("Blocked moves", () => {
  const blocked = { ...item(5, "Web"), predecessors: [{ id: 7, title: "Payments API", url: "" }, { id: 8, title: "Card schema", url: "" }] };

  test("dragging a Blocked Work Item from the Backlog into a Pipeline asks first, naming its open Predecessors", () => {
    const board = [pipeline(1, "Web", [bucket(10)])];
    expect(blockedMoveQuestion(board, blocked)).toBe(
      "#5 is Blocked by its open Predecessors:\n#7 Payments API\n#8 Card schema\n\nMove it into the Pipeline anyway?",
    );
  });

  test("a Predecessor the user can't read is named by its id alone", () => {
    const unreadable = { ...item(5, "Web"), predecessors: [{ id: 9, title: null, url: "" }] };
    expect(blockedMoveQuestion([pipeline(1, "Web", [bucket(10)])], unreadable)).toBe(
      "#5 is Blocked by its open Predecessors:\n#9 (you can't read it in Azure DevOps)\n\nMove it into the Pipeline anyway?",
    );
  });

  test("a Work Item that isn't Blocked, or is already in a Pipeline, moves without asking", () => {
    expect(blockedMoveQuestion([pipeline(1, "Web", [bucket(10)])], item(5, "Web"))).toBeNull();
    expect(blockedMoveQuestion([pipeline(1, "Web", [bucket(10, { items: [5] }), bucket(11)])], blocked)).toBeNull();
  });
});

describe("Prompts", () => {
  test("{workItem} is the only Prompt Token", () => {
    expect(checkPrompt("Implement {workItem} with tests.")).toBeNull();
    expect(checkPrompt("No tokens at all.")).toBeNull();
    expect(checkPrompt("Do {workItem} on {branch}")).toBe("{branch} isn't a Prompt Token. The only one is {workItem}.");
    expect(checkPrompt("Do {workitem}")).toBe("{workitem} isn't a Prompt Token. The only one is {workItem}.");
    expect(checkPrompt("Do { workItem }")).toBe("{ workItem } isn't a Prompt Token. The only one is {workItem}.");
  });

  test("render with every {workItem} replaced by the Work Item's URL", () => {
    expect(renderPrompt("Do {workItem}, then review {workItem}.", { url: "https://x/1" })).toBe("Do https://x/1, then review https://x/1.");
  });
});

describe("Retry", () => {
  test("runs the current Bucket again once its Run has ended", () => {
    const board = (status: RunStatus | null, prompt?: string | null) => [pipeline(1, "Web", [bucket(10, { items: [5], run: status, prompt })])];
    expect(checkRetry(board("failed"), 5)).toBeNull();
    expect(checkRetry(board("interrupted"), 5)).toBeNull();
    expect(checkRetry(board("stopped"), 5)).toBeNull();
    expect(checkRetry(board("finished"), 5)).toBeNull();
    expect(checkRetry(board(null), 5)).toBeNull();
    expect(checkRetry(board("running"), 5)).toBe("#5 has a Run in progress in B10. Wait for it to end.");
    expect(checkRetry(board("awaiting_approval"), 5)).toBe("#5 has a Run in progress in B10. Wait for it to end.");
    expect(checkRetry(board("failed", null), 5)).toBe("B10 has no Prompt yet. Write one to enable it.");
    expect(checkRetry(board("failed"), 6)).toBe("#6 isn't in a Pipeline.");
  });

  test("has nothing to run in a Status Bucket", () => {
    const board = [pipeline(1, "Web", [{ ...statusBucket(10, "Closed"), workItems: [{ ...item(5, "Web"), run: null, cleaningUp: false, outOfScope: false, inbox: null }] }])];
    expect(checkRetry(board, 5)).toBe("B10 is a Status Bucket, so it has no Run to retry.");
  });
});

describe("Project States", () => {
  test("are listed once each in process order, warning which types lack them", () => {
    expect(
      projectStates([
        { type: "User Story", states: ["New", "Active", "Closed"], doneByProcess: ["Closed"] },
        { type: "Bug", states: ["New", "Triaged", "Closed"], doneByProcess: ["Closed"] },
        { type: "Task", states: ["New", "Closed"], doneByProcess: ["Closed"] },
      ]),
    ).toEqual([
      { name: "New", warning: null },
      { name: "Active", warning: "Active isn't a state of Bug or Task Work Items, so they can't move into this Bucket." },
      { name: "Closed", warning: null },
      { name: "Triaged", warning: "Triaged isn't a state of User Story or Task Work Items, so they can't move into this Bucket." },
    ]);
  });
});

describe("Bucket changes", () => {
  test("an empty Bucket can be reordered or deleted", () => {
    expect(checkBucketEmpty(bucket(10))).toBeNull();
  });

  test("a Bucket holding Work Items can't be reordered or deleted", () => {
    expect(checkBucketEmpty(bucket(10, { items: [5, 6] }))).toBe("B10 holds 2 Work Items. Only an empty Bucket can be moved or deleted.");
    expect(checkBucketEmpty(bucket(10, { items: [5] }))).toBe("B10 holds 1 Work Item. Only an empty Bucket can be moved or deleted.");
  });

  test("a Bucket's Prompt can't change while uncommitted changes lock a Work Item in it", () => {
    expect(checkPromptChange(bucket(10, { items: [5], run: "stopped", dirty: true }))).toBe(
      "#5 has uncommitted changes from its stopped Run in B10, so its Prompt can't change. Discard them or commit them as WIP first.",
    );
    expect(checkPromptChange(bucket(10, { items: [5], run: "stopped" }))).toBeNull();
    expect(checkPromptChange(bucket(10, { items: [5], run: "running" }))).toBeNull();
  });
});

describe("Pipeline changes", () => {
  test("only an empty Pipeline can be deleted", () => {
    expect(checkPipelineDeletion(pipeline(1, "Web", [bucket(10), bucket(11)]))).toBeNull();
    expect(checkPipelineDeletion(pipeline(1, "Web", [bucket(10, { items: [5] }), bucket(11, { items: [6] })]))).toBe(
      "P1 holds 2 Work Items. Only an empty Pipeline can be deleted.",
    );
  });
});

function pipeline(id: number, project: string, buckets: Pipeline["buckets"]): Pipeline {
  return { id, name: `P${id}`, repoBindingId: 1, tracker: "ado", project, repo: "web-app", baseBranch: "main", buckets };
}

function bucket(
  id: number,
  opts: { prompt?: string | null; review?: AllowlistReview; items?: number[]; run?: RunStatus | null; dirty?: boolean } = {},
): Pipeline["buckets"][number] {
  return {
    id,
    name: `B${id}`,
    kind: "prompt",
    prompt: opts.prompt === undefined ? "Do {workItem}" : opts.prompt,
    allowlist: [],
    review: opts.review ?? null,
    model: null,
    effort: null,
    postResult: false,
    workItems: (opts.items ?? []).map(i => ({
      ...item(i, "Web"),
      outOfScope: false,
      run: opts.run ? { id: 1, status: opts.run, lastLine: null, approvals: [], question: null, dirty: opts.dirty ?? false, dismissed: false } : null,
      cleaningUp: false,
      inbox: null,
    })),
  };
}

function statusBucket(id: number, state: string): Pipeline["buckets"][number] {
  return { id, name: `B${id}`, kind: "status", state, workItems: [] };
}

function item(id: number, project: string) {
  return { id, tracker: "ado" as const, number: id, title: "", type: "Task", state: "Active", tags: [], project, sprint: null, url: "", predecessors: [] };
}
