// Flows: Inbox and Board, flow 10: Copy or delete a Pipeline.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

type Flow = Awaited<ReturnType<typeof flows.start>>;

// Mobile's process has no "Resolved", so the copy's Status Bucket needs a State picked by hand.
const MOBILE_STATES = ["New", "Active", "Done", "Closed"].map(name => ({ name, closed: name === "Closed" }));

/**
 * A Pipeline "Features" on Web's web-app, with a Prompt Bucket "Analyze" holding one Work Item (so it's Work in
 * Progress) and a Status Bucket "Resolved"; and a second Repo Binding, Mobile's mobile-app, to copy it onto.
 */
async function featuresPipelineWithWorkInProgress(flow: Flow) {
  await flow.configure(["Web", "Mobile"]);
  for (const type of ["User Story", "Feature", "Bug", "Task"]) flow.ado.setStates("Mobile", type, MOBILE_STATES);
  const web = await flow.repoBinding("Web", "web-app");
  await flow.repoBinding("Mobile", "mobile-app");
  const { id } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId: web })).body as { id: number };
  const [analyze] = await flow.addBuckets(id, ["Analyze", "=Resolved"]);
  flow.ado.add({ id: 101, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await flow.post("/api/backlog/refresh");
  await flow.put("/api/work-items/101/placement", { bucketId: analyze });
  await flow.endedRuns(101, 1);
  return id;
}

describe("Copy or delete a Pipeline", () => {
  test("Copy names the copy, picks its Repo Binding and its Status Buckets' States; the copy stays shown and only an empty Pipeline can be deleted", async () => {
    const flow = await flows.start();
    await featuresPipelineWithWorkInProgress(flow);

    await flow.open("#/backlog");
    const workInProgressOnly = flow.page.getByRole("button", { name: "Work in Progress only" });
    await workInProgressOnly.click();
    await expect(workInProgressOnly).toHaveAttribute("aria-pressed", "true");

    const features = flow.page.getByRole("region", { name: "Features", exact: true });
    await expect(features.getByText("Login page")).toBeVisible();
    // It holds a Work Item, so it can't be deleted.
    await expect(features.getByRole("button", { name: "Delete Pipeline" })).toBeDisabled();
    await expect(features.getByText("Features holds 1 Work Item. Only an empty Pipeline can be deleted.")).toBeVisible();

    await features.getByRole("button", { name: "Copy" }).click();
    const dialog = flow.page.getByRole("dialog", { name: "Copy Features" });
    await expect(dialog.getByLabel("Name")).toHaveValue("Features (copy)");
    // On its own Repo Binding the Status Bucket keeps its State.
    await expect(dialog.getByRole("combobox", { name: "State for Resolved" })).toHaveValue("Resolved");

    await dialog.getByLabel("Name").fill("Mobile features");
    await flow.choose("Repo Binding", "Mobile/mobile-app @ main");
    await expect(dialog.getByText("The copy's project has no State named Resolved. Pick one.")).toBeVisible();
    await expect(dialog.getByText("each Prompt's Allowlist awaits your review again", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Copy" })).toBeDisabled();
    await dialog.getByRole("combobox", { name: "State for Resolved" }).selectOption("Done");
    await dialog.getByRole("button", { name: "Copy" }).click();

    await expect(dialog).toBeHidden();
    // Empty, so not Work in Progress, but just copied, so still shown.
    await expect(workInProgressOnly).toHaveAttribute("aria-pressed", "true");
    const copy = flow.page.getByRole("region", { name: "Mobile features" });
    await expect(copy.getByText("Mobile/mobile-app @ main")).toBeVisible();
    await expect(copy.getByText("Sets the state to Done in", { exact: false })).toBeVisible();
    await expect(copy.getByText("Review the Allowlist to enable this Bucket")).toBeVisible();
    await expect(copy.getByText("Login page")).toBeHidden();

    // Kept only for this visit: once the user leaves the Board and comes back, the filter hides it.
    const nav = flow.page.getByRole("navigation");
    await nav.getByRole("link", { name: "Inbox" }).click();
    await nav.getByRole("link", { name: "Board" }).click();
    await expect(flow.page.getByRole("button", { name: "Work in Progress only · 1 hidden" })).toBeVisible();
    await expect(copy).toBeHidden();
    await workInProgressOnly.click();
    await expect(copy).toBeVisible();

    // The empty copy can be deleted, but only once the confirm is accepted.
    const dismissed = flow.answerConfirm({ accept: false });
    await copy.getByRole("button", { name: "Delete Pipeline" }).click();
    expectValue(await dismissed).toBe("Delete the Pipeline Mobile features?");
    await expect(copy).toBeVisible();

    const accepted = flow.answerConfirm();
    await copy.getByRole("button", { name: "Delete Pipeline" }).click();
    expectValue(await accepted).toBe("Delete the Pipeline Mobile features?");
    await expect(copy).toBeHidden();
    await expect(features).toBeVisible();
    const names = ((await flow.get("/api/board")).body.pipelines as { name: string }[]).map(p => p.name);
    expectValue(names).toEqual(["Features"]);
  });
});
