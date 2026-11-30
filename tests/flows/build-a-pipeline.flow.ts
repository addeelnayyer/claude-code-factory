// Flows: Inbox and Board, flow 9: Build a Pipeline.
import { expect as expectValue, describe, test } from "bun:test";
import type { Locator } from "@playwright/test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

type Flow = Awaited<ReturnType<typeof flows.start>>;

/** The Pipeline's row on the Board. */
const pipelineRow = (flow: Flow, name: string) => flow.page.getByRole("region", { name });

/** The names of the Buckets in a Pipeline's row, left to right, as the accessibility tree has them. */
const bucketOrder = async (row: Locator) => [...(await row.ariaSnapshot()).matchAll(/- group "([^"]*)"/g)].map(m => m[1]);

describe("Build a Pipeline", () => {
  test("New Pipeline with a Name and a Repo Binding, then Create, adds the Pipeline to the Board", async () => {
    const flow = await flows.start();
    await flow.configure(["Web", "Mobile"]);
    const web = await flow.repoBinding("Web", "web-app");
    await flow.repoBinding("Mobile", "mobile-app");

    await flow.open("#/backlog");
    await flow.page.getByRole("button", { name: "New Pipeline" }).click();
    await flow.page.getByRole("textbox", { name: "Name", exact: true }).fill("Features");
    await expect(flow.page.getByRole("combobox", { name: "Repo Binding" })).toHaveText("Mobile/mobile-app @ main"); // the first, as listed
    await flow.page.getByRole("combobox", { name: "Repo Binding" }).click();
    await flow.page.getByRole("option", { name: "Web/web-app @ main" }).click();
    await flow.page.getByRole("button", { name: "Create" }).click();

    const row = pipelineRow(flow, "Features");
    await expect(row.getByRole("heading", { name: "Features" })).toBeVisible();
    await expect(row).toContainText("Web/web-app @ main");
    await expect(row).toContainText("No Buckets yet. Add the first one; Work Items enter the Pipeline there.");
    await expect(flow.page.getByRole("button", { name: "Create" })).toBeHidden();
    const { pipelines } = (await flow.get("/api/board")).body as { pipelines: { name: string; repoBindingId: number }[] };
    expectValue(pipelines.map(({ name, repoBindingId }) => ({ name, repoBindingId }))).toEqual([{ name: "Features", repoBindingId: web }]);
  });

  test("a Prompt Bucket stays disabled until its proposed Allowlist is reviewed, and a Status Bucket sets a State", async () => {
    const flow = await flows.start();
    flow.ado.add({ id: 101, title: "Login page", type: "User Story", state: "New", project: "Web" });
    await flow.configure(["Web"]);
    await flow.post("/api/backlog/refresh");
    const repoBindingId = await flow.repoBinding("Web", "web-app");
    const pipelineId = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body.id as number;
    flow.proposer.hold();
    flow.claude.hold();

    await flow.open("#/backlog");
    const row = pipelineRow(flow, "Features");
    await row.getByRole("button", { name: "Add Bucket" }).click();
    await expect(row.getByRole("radio", { name: "✦ Prompt Bucket" })).toBeChecked();
    await row.getByRole("textbox", { name: "Bucket name" }).fill("Implement");
    await row.getByRole("textbox", { name: "Prompt" }).fill("Implement {workItem} test-first.");
    await row.getByRole("combobox", { name: "Model" }).selectOption({ label: "Opus 5.5" });
    await row.getByRole("combobox", { name: "Effort" }).selectOption("high");
    await row.getByRole("checkbox", { name: /Post each finished Run's result as a comment/ }).check();
    await row.getByRole("button", { name: "Save" }).click();

    const implement = row.getByRole("group", { name: "Implement" });
    await expect(implement).toContainText("Implement {workItem} test-first.");
    await expect(implement).toContainText("Opus 5.5 · high effort · posts results to Azure DevOps");
    // While Claude proposes, and until the proposal is reviewed, the Bucket takes no Work Items.
    await expect(implement.getByText("Claude is reading the Prompt to propose an Allowlist…")).toBeVisible();
    const proposal = await flow.proposer.nextProposal();
    expectValue(proposal.request.prompt).toBe("Implement {workItem} test-first.");
    proposal.answer(["Bash(bun test:*)", "Edit"]);
    await expect(implement.getByText("Review the Allowlist to enable this Bucket")).toBeVisible();
    const bucketId = await bucketIdOf(flow, "Implement");
    const refused = await flow.put("/api/work-items/101/placement", { bucketId });
    expectValue(refused.body.error).toBe("Implement's Allowlist hasn't been reviewed for its Prompt. Review it to enable the Bucket.");

    // Review it: drop one proposed pattern, add another, and accept.
    await expect(implement.getByRole("textbox", { name: /^Tool pattern \d+$/ })).toHaveCount(7); // the read-only baseline and the two proposed
    await implement.getByRole("button", { name: "Remove Edit" }).click();
    await implement.getByRole("textbox", { name: "Tool pattern to add" }).fill("Bash(bun run lint)");
    await implement.getByRole("button", { name: "Add", exact: true }).click();
    await implement.getByRole("button", { name: "Accept 7 entries" }).click();

    await expect(implement.getByText("Review the Allowlist to enable this Bucket")).toBeHidden();
    const reviewed = ["Read", "Grep", "Glob", "Bash(git status:*)", "Bash(git diff:*)", "Bash(bun test:*)", "Bash(bun run lint)"];
    expectValue(await bucketOf(flow, "Implement")).toMatchObject({
      kind: "prompt",
      prompt: "Implement {workItem} test-first.",
      model: "opus",
      effort: "high",
      postResult: true,
      allowlist: reviewed,
      review: null,
    });

    // The reviewed Allowlist can still be edited.
    await implement.getByRole("button", { name: "▸ Allowlist · 7" }).click();
    await implement.getByRole("button", { name: "Remove Grep" }).click();
    await expect(implement.getByRole("button", { name: "▾ Allowlist · 6" })).toBeVisible();
    await implement.getByRole("textbox", { name: "Tool pattern to allow" }).fill("Write");
    await implement.getByRole("button", { name: "Add", exact: true }).click();
    await expect(implement.getByRole("button", { name: "▾ Allowlist · 7" })).toBeVisible();
    expectValue((await bucketOf(flow, "Implement")).allowlist).toEqual([...reviewed.filter(p => p !== "Grep"), "Write"]);

    // A Status Bucket: picking a State names it.
    await row.getByRole("button", { name: "Add Bucket" }).click();
    await row.getByRole("radio", { name: "◆ Status Bucket" }).click();
    await row.getByRole("combobox", { name: "State" }).selectOption("Resolved");
    await expect(row.getByRole("textbox", { name: "Bucket name" })).toHaveValue("Resolved");
    await row.getByRole("button", { name: "Save" }).click();

    await expect(row.getByRole("group", { name: "Resolved" })).toContainText("Sets the state to Resolved in Azure DevOps");
    const { pipelines } = (await flow.get("/api/board")).body as { pipelines: { id: number; buckets: Record<string, unknown>[] }[] };
    expectValue(pipelines.find(p => p.id === pipelineId)!.buckets.map(b => b.name)).toEqual(["Implement", "Resolved"]);
    expectValue(await bucketOf(flow, "Resolved")).toMatchObject({ kind: "status", state: "Resolved" });

    // Reviewed, the Prompt Bucket takes the Work Item, and its Run gets the Prompt, model, effort and Allowlist.
    expectValue((await flow.put("/api/work-items/101/placement", { bucketId })).status).toBe(200);
    const { spec } = await flow.claude.nextRun();
    expectValue(spec.prompt).toStartWith("Implement https://dev.azure.com/");
    expectValue(spec.prompt).toEndWith(" test-first.");
    expectValue({ model: spec.model, effort: spec.effort }).toEqual({ model: "opus", effort: "high" });
    expectValue(spec.allowedTools).toEqual(expectValue.arrayContaining(["Bash(bun test:*)", "Write"]));
  });

  test("only empty Buckets can be reordered or deleted, and deleting asks with a native confirm", async () => {
    const flow = await flows.start();
    flow.ado.add({ id: 101, title: "Login page", type: "User Story", state: "New", project: "Web" });
    await flow.configure(["Web"]);
    await flow.post("/api/backlog/refresh");
    const repoBindingId = await flow.repoBinding("Web", "web-app");
    const pipelineId = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body.id as number;
    flow.claude.hold(); // Implement's Run keeps running, so the Work Item stays in Implement
    const [implement] = await flow.addBuckets(pipelineId, ["Implement", "?Draft", "=Resolved"]);
    expectValue((await flow.put("/api/work-items/101/placement", { bucketId: implement })).status).toBe(200);
    await flow.claude.nextRun();

    await flow.open("#/backlog");
    const row = pipelineRow(flow, "Features");
    const holding = row.getByRole("group", { name: "Implement" });
    await expect(holding.getByRole("article").filter({ hasText: "Login page" })).toBeVisible();
    await expect(holding.getByText("Implement holds 1 Work Item. Only an empty Bucket can be moved or deleted.")).toBeVisible();
    await expect(holding.getByRole("button", { name: "▶" })).toBeDisabled();
    await expect(holding.getByRole("button", { name: "Delete" })).toBeDisabled();

    // Draft is empty: move it right of Resolved, then back.
    await row.getByRole("group", { name: "Draft" }).getByRole("button", { name: "▶" }).click();
    await expect.poll(() => bucketOrder(row)).toEqual(["Implement", "Resolved", "Draft"]);
    expectValue(await bucketNames(flow)).toEqual(["Implement", "Resolved", "Draft"]);
    await expect(row.getByRole("group", { name: "Draft" }).getByRole("button", { name: "▶" })).toBeDisabled(); // now the last
    await row.getByRole("group", { name: "Draft" }).getByRole("button", { name: "◀" }).click();
    await expect.poll(() => bucketOrder(row)).toEqual(["Implement", "Draft", "Resolved"]);
    expectValue(await bucketNames(flow)).toEqual(["Implement", "Draft", "Resolved"]);

    // Delete asks first; dismissed, the Bucket stays.
    const dismissed = flow.answerConfirm({ accept: false });
    await row.getByRole("group", { name: "Draft" }).getByRole("button", { name: "Delete" }).click();
    expectValue(await dismissed).toBe("Delete the Bucket Draft?");
    await expect(row.getByRole("group", { name: "Draft" })).toBeVisible();

    const accepted = flow.answerConfirm();
    await row.getByRole("group", { name: "Draft" }).getByRole("button", { name: "Delete" }).click();
    await accepted;
    await expect(row.getByRole("group", { name: "Draft" })).toBeHidden();
    expectValue(await bucketNames(flow)).toEqual(["Implement", "Resolved"]);

    // The server refuses as well for the Bucket holding a Work Item.
    const why = "Implement holds 1 Work Item. Only an empty Bucket can be moved or deleted.";
    expectValue((await flow.del(`/api/buckets/${implement}`)).body.error).toBe(why);
    expectValue((await flow.put(`/api/buckets/${implement}/position`, { position: 1 })).body.error).toBe(why);
    expectValue(await bucketNames(flow)).toEqual(["Implement", "Resolved"]);
  });
});

/** Every Bucket on the board, by name. */
async function buckets(flow: Flow) {
  const { pipelines } = (await flow.get("/api/board")).body as { pipelines: { buckets: Record<string, any>[] }[] };
  return pipelines.flatMap(p => p.buckets);
}

const bucketOf = async (flow: Flow, name: string) => (await buckets(flow)).find(b => b.name === name)!;
const bucketIdOf = async (flow: Flow, name: string) => (await bucketOf(flow, name)).id as number;
const bucketNames = async (flow: Flow) => (await buckets(flow)).map(b => b.name as string);
