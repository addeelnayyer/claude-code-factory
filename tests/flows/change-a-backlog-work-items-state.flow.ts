// Flows: Inbox and Board, flow 13: Change a Backlog Work Item's State.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

type Flow = Awaited<ReturnType<typeof flows.start>>;

/** A Flow with one Active User Story, #101 "Login page", in the Backlog of project Web. */
async function withBacklogItem() {
  const flow = await flows.start();
  flow.ado.add({ id: 101, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await flow.configure(["Web"]);
  await flow.post("/api/backlog/refresh");
  return flow;
}

/** The Backlog's card titled `title`. */
const backlogCard = (flow: Flow, title: string) =>
  flow.page.getByRole("region", { name: "Backlog" }).getByRole("article").filter({ hasText: title });

/** Opens the drawer of the Backlog card titled `title` by clicking the card. */
async function openFromBacklog(flow: Flow, title: string) {
  await flow.open("#/backlog");
  await backlogCard(flow, title).click();
  const drawer = flow.page.getByRole("dialog", { name: title });
  await expect(drawer).toBeVisible();
  return drawer;
}

describe("Change a Backlog Work Item's State", () => {
  test("picking a State in a Backlog Work Item's drawer writes it to the Tracker", async () => {
    const flow = await withBacklogItem();
    const drawer = await openFromBacklog(flow, "Login page");

    const picker = drawer.getByRole("combobox", { name: /^State in Azure DevOps/ });
    await expect(picker).toHaveValue("Active");
    // The type's States are offered, closed ones marked (unless the name already says so).
    await expect(picker.getByRole("option")).toHaveText(["New", "Active", "Resolved", "Closed", "Removed (closed)"]);
    await picker.selectOption("Resolved");

    await flow.eventually(async () => flow.ado.stateWrites.length > 0, "the State reaching the Tracker");
    expectValue(flow.ado.stateWrites).toEqual([{ id: 101, state: "Resolved" }]);
    await expect(picker).toHaveValue("Resolved");
    // An open State keeps it in the Backlog. The open drawer hides the board, so close it first.
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(backlogCard(flow, "Login page")).toBeVisible();
  });

  test("picking a closed State takes the Work Item out of the Backlog", async () => {
    const flow = await withBacklogItem();
    const drawer = await openFromBacklog(flow, "Login page");
    const picker = drawer.getByRole("combobox", { name: /^State in Azure DevOps/ });

    await picker.selectOption("Closed");

    await expect(drawer.getByText('"Closed" is a closed State, so this Work Item has left the Backlog.')).toBeVisible();
    expectValue(flow.ado.stateWrites).toEqual([{ id: 101, state: "Closed" }]);
    await expect(picker).toBeDisabled();
    await drawer.getByRole("button", { name: "Close" }).click();
    await expect(flow.page.getByRole("region", { name: "Backlog" })).toBeVisible();
    await expect(backlogCard(flow, "Login page")).toHaveCount(0);
  });

  test("the drawer of a Work Item in a Pipeline shows its State but offers no State picker", async () => {
    const flow = await withBacklogItem();
    const repoBindingId = await flow.repoBinding("Web", "web-app");
    const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
    const [active] = await flow.addBuckets(pipelineId, ["=Active"]);
    await flow.put("/api/work-items/101/placement", { bucketId: active });

    await flow.open("#/backlog");
    // It's the only card on the board: the Backlog is empty once it's placed.
    await expect(backlogCard(flow, "Login page")).toHaveCount(0);
    await flow.page.getByRole("main").getByRole("article").filter({ hasText: "Login page" }).click();
    const drawer = flow.page.getByRole("dialog", { name: "Login page" });

    await expect(drawer.getByText("State in Azure DevOps: Active")).toBeVisible();
    await expect(drawer.getByRole("combobox")).toHaveCount(0);
  });
});
