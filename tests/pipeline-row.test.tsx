// A Pipeline's swimlane on the board (ADR 0012), rendered to static markup: what the user reads and can do, never class
// names or colours.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { BoardWorkItem, Bucket, Pipeline, RunBrief, RunStatus } from "../src/web/api.ts";
import { PipelineRow } from "../src/web/components/PipelineRow.tsx";
import { TooltipProvider } from "../src/web/components/ui/tooltip.tsx";

let nextId = 1;

const run = (status: RunStatus): RunBrief => ({ id: nextId++, status, lastLine: null, approvals: [], question: null, dirty: false, dismissed: false });

function workItem(title: string, run: RunBrief | null): BoardWorkItem {
  const id = nextId++;
  return {
    id,
    number: id,
    title,
    type: "Bug",
    state: "Active",
    tracker: "ado",
    project: "Web",
    sprint: null,
    tags: [],
    url: `https://dev.azure.com/contoso/Web/_workitems/edit/${id}`,
    predecessors: [],
    run,
    cleaningUp: false,
    outOfScope: false,
    inbox: null,
  } as unknown as BoardWorkItem;
}

const prompt = (name: string, ...workItems: BoardWorkItem[]): Bucket => ({
  id: nextId++,
  name,
  workItems,
  kind: "prompt",
  prompt: `${name} {workItem}`,
  allowlist: [],
  review: null,
  model: null,
  effort: null,
  postResult: false,
});

const features = (): Pipeline => ({
  id: nextId++,
  name: "Features",
  repoBindingId: 1,
  tracker: "ado",
  project: "Web",
  repo: "web-app",
  baseBranch: "main",
  buckets: [prompt("Analyze", workItem("Login page", run("running")), workItem("Export fails", run("failed"))), prompt("Build"), prompt("Ship", workItem("Signup form", null))],
});

const render = (pipeline: Pipeline, collapsed: boolean) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <PipelineRow pipeline={pipeline} pipelines={[pipeline]} collapsed={collapsed} onCollapse={() => {}} onMove={() => {}} onError={() => {}} onCopied={() => {}} />
    </TooltipProvider>,
  );

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("a Pipeline's swimlane", () => {
  test("its heading is a button that says whether its Buckets are shown", () => {
    expect(render(features(), false)).toMatch(/<h2[^>]*><button[^>]*aria-expanded="true"[^>]*>.*?Features<\/button><\/h2>/);
    expect(render(features(), true)).toMatch(/<h2[^>]*><button[^>]*aria-expanded="false"[^>]*>.*?Features<\/button><\/h2>/);
  });

  test("collapsed, it shows each Bucket's name and Work Item count, and a lamp named by each Run's status, but no strips", () => {
    const html = render(features(), true);
    expect(text(html)).toContain("Analyze 2");
    expect(text(html)).toContain("Build 0");
    expect(text(html)).toContain("Ship 1");
    expect(html).toContain('role="img" aria-label="running"');
    expect(html).toContain('role="img" aria-label="failed"');
    expect(html).not.toContain("Login page");
    expect(html).not.toContain("<article");
  });

  test("expanded, it shows its Buckets with their strips and the Pipeline's actions", () => {
    const html = render(features(), false);
    expect(html).toContain("Login page");
    expect(html).toMatch(/role="group" aria-label="Analyze"/);
    expect(text(html)).toContain("Add Bucket");
    expect(html).toContain('aria-label="Delete Pipeline Features"');
  });

  test("a strip in a Bucket offers the move to the next Bucket, with the reason as text when it can't move", () => {
    const html = render(features(), false);
    // Login page's Run is going, so it can't move yet; a Work Item in the last Bucket has nowhere to move.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Move to Build<\/button>/);
    expect(text(html)).toContain("has a Run in progress in Analyze. Wait for it to end.");
    expect(text(html)).not.toContain("Move to Ship");
  });
});
