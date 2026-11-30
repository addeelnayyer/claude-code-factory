// Flows: Inbox and Board, flow 3, Triage Arrivals.
import { describe, expect as expectValue, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

type Flow = Awaited<ReturnType<typeof flows.start>>;

const task = (id: number, title: string, project: string) => ({ id, title, type: "Task", state: "Active", project });

async function pipeline(flow: Flow, name: string, repoBindingId: number) {
  const res = await flow.post("/api/pipelines", { name, repoBindingId });
  if (res.status !== 201) throw new Error(`creating Pipeline ${name} failed: ${res.body.error}`);
  return res.body.id as number;
}

/**
 * Projects Web (Pipelines Features and Hotfixes) and Api (Pipeline Services), checked once while empty so later Work Items
 * are Arrivals, with the Board open; then three new Work Items come in on a Refresh of the Backlog.
 */
async function arrivalsOnTheBoard() {
  const flow = await flows.start();
  await flow.configure(["Web", "Api"]);
  await flow.post("/api/backlog/refresh"); // the first check: from here on, a new Work Item is an Arrival
  const web = await flow.repoBinding("Web", "web-app");
  const api = await flow.repoBinding("Api", "api");
  const pipelines = {
    features: await pipeline(flow, "Features", web),
    hotfixes: await pipeline(flow, "Hotfixes", web),
    services: await pipeline(flow, "Services", api),
  };

  await flow.open("#/backlog");
  const backlog = flow.page.getByRole("region", { name: "Backlog" });
  await expect(backlog.getByText("No Work Items. Check Settings, then refresh.")).toBeVisible();
  flow.ado.add(task(101, "Login page", "Web"), task(102, "Signup form", "Web"), task(201, "Rate limits", "Api"));
  // The Backlog refreshes itself once on load; the button is named Refresh again once that's done.
  await backlog.getByRole("button", { name: "Refresh", exact: true }).click();

  const dialog = flow.page.getByRole("dialog", { name: "3 Arrivals" });
  return { flow, backlog, dialog, pipelines, bay: (project: string) => dialog.getByRole("region", { name: project }) };
}

/** The Backlog's Work Items by number, with the Pipeline each is Lined Up for. */
async function linedUp(flow: Flow) {
  const { workItems } = (await flow.get("/api/backlog")).body as { workItems: { number: number; linedUp?: { pipeline: string } }[] };
  return Object.fromEntries(workItems.map(w => [w.number, w.linedUp?.pipeline ?? null]));
}

/** The pending Arrivals' numbers. */
async function pending(flow: Flow) {
  const groups = (await flow.get("/api/arrivals")).body as { arrivals: { number: number }[] }[];
  return groups.flatMap(g => g.arrivals.map(a => a.number)).sort();
}

describe("Triage Arrivals", () => {
  test("a Backlog refresh that brings new Work Items opens the Arrivals dialog, one bay per project, all ticked", async () => {
    const { dialog, bay } = await arrivalsOnTheBoard();

    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("New since you last looked. Line them up?")).toBeVisible();
    await expect(bay("Web").getByRole("checkbox", { name: "Pick #101" })).toBeChecked();
    await expect(bay("Web").getByRole("checkbox", { name: "Pick #102" })).toBeChecked();
    await expect(bay("Web").getByText("2/2")).toBeVisible();
    await expect(bay("Web").getByRole("combobox", { name: "Pipeline for Web" })).toHaveText("Features");
    await expect(bay("Api").getByRole("checkbox", { name: "Pick #201" })).toBeChecked();
    await expect(bay("Api").getByRole("combobox", { name: "Pipeline for Api" })).toHaveText("Services");
    await expect(dialog.getByRole("button", { name: "Line Up 3" })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: "Pass 3" })).toBeEnabled();
  });

  test("unticking and ticking, then choosing a Pipeline per bay and Line Up N, Lines Up the ticked ones", async () => {
    const { flow, dialog, bay } = await arrivalsOnTheBoard();

    await bay("Web").getByRole("checkbox", { name: "Pick #102" }).click();
    await expect(bay("Web").getByRole("checkbox", { name: "Pick #102" })).not.toBeChecked();
    await bay("Web").getByRole("checkbox", { name: "Pick #102" }).click();
    await bay("Web").getByRole("checkbox", { name: "Pick #101" }).click();
    await expect(bay("Web").getByText("1/2")).toBeVisible();
    await bay("Web").getByRole("combobox", { name: "Pipeline for Web" }).click();
    await flow.page.getByRole("option", { name: "Hotfixes" }).click();
    await expect(bay("Web").getByRole("combobox", { name: "Pipeline for Web" })).toHaveText("Hotfixes");
    await dialog.getByRole("button", { name: "Line Up 2" }).click();

    // What's left is the one unticked, still pending and, while the dialog stays open, still unticked.
    const rest = flow.page.getByRole("dialog", { name: "1 Arrival" });
    await expect(rest.getByRole("checkbox", { name: "Pick #101" })).not.toBeChecked();
    await expect(rest.getByRole("region", { name: "Api" })).toHaveCount(0);
    expectValue(await linedUp(flow)).toEqual({ 101: null, 102: "Hotfixes", 201: "Services" });
    expectValue(await pending(flow)).toEqual([101]);
  });

  test("a bay the server refuses is reported, and the other bays are still Lined Up", async () => {
    const { flow, dialog, bay, pipelines } = await arrivalsOnTheBoard();
    await bay("Web").getByRole("combobox", { name: "Pipeline for Web" }).click();
    await flow.page.getByRole("option", { name: "Hotfixes" }).click();
    // Hotfixes goes between choosing it and Lining Up for it, so the server refuses Web's bay.
    await flow.page.route("**/api/backlog/lined-up", async route => {
      if (route.request().postDataJSON().pipelineId === pipelines.hotfixes) await flow.del(`/api/pipelines/${pipelines.hotfixes}`);
      await route.continue();
    });
    await dialog.getByRole("button", { name: "Line Up 3" }).click();

    const rest = flow.page.getByRole("dialog", { name: "2 Arrivals" });
    await expect(rest.getByText(/^Web wasn't Lined Up: \S/)).toBeVisible();
    await expect(rest.getByRole("region", { name: "Web" })).toBeVisible();
    await expect(rest.getByRole("region", { name: "Api" })).toHaveCount(0);
    expectValue(await linedUp(flow)).toEqual({ 101: null, 102: null, 201: "Services" });
    expectValue(await pending(flow)).toEqual([101, 102]);
  });

  test("a bay left out with Don't Line Up yet stays pending, and Pass N passes the ticked ones", async () => {
    const { flow, backlog, dialog, bay } = await arrivalsOnTheBoard();
    await bay("Web").getByRole("combobox", { name: "Pipeline for Web" }).click();
    await flow.page.getByRole("option", { name: "Don't Line Up yet" }).click();
    await expect(bay("Web").getByRole("combobox", { name: "Pipeline for Web" })).toHaveText("Don't Line Up yet");
    await dialog.getByRole("button", { name: "Line Up 1" }).click();

    const rest = flow.page.getByRole("dialog", { name: "2 Arrivals" });
    await expect(rest.getByRole("region", { name: "Api" })).toHaveCount(0);
    expectValue(await pending(flow)).toEqual([101, 102]);
    await rest.getByRole("button", { name: "Pass 2" }).click();

    await expect(flow.page.getByRole("dialog")).toHaveCount(0);
    expectValue(await pending(flow)).toEqual([]);
    // Passed, they stay in the Backlog as ordinary Work Items, not Lined Up.
    expectValue(await linedUp(flow)).toEqual({ 101: null, 102: null, 201: "Services" });
    await expect(backlog.getByText("Login page")).toBeVisible();
    await expect(backlog.getByRole("button", { name: /Arrival/ })).toHaveCount(0);
  });

  test("closing without acting keeps the Arrivals pending, and the Backlog's N Arrivals button reopens the dialog", async () => {
    const { flow, backlog, dialog } = await arrivalsOnTheBoard();
    await dialog.getByRole("button", { name: "Close" }).click();

    await expect(dialog).toHaveCount(0);
    expectValue(await pending(flow)).toEqual([101, 102, 201]);
    await backlog.getByRole("button", { name: "3 Arrivals" }).click();

    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: "Pick #201" })).toBeChecked();
  });
});
