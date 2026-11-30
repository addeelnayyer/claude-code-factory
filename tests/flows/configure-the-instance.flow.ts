// Flows: setup: Configure the Instance. Settings
// sets the Tracker scope and the Instance's other settings, Save keeps them and refreshes the Backlog when the scope
// changed, the Unblocking States offered for the saved projects are ticked and saved, and notifications are turned on.
//
// Headless Chromium has no push service, so one stands in (see support/push.ts).
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows, type Flow } from "./support/flow.ts";
import { standInPushService } from "./support/push.ts";

const flows = useFlows();

const DAY_MS = 24 * 60 * 60 * 1000;

/** Settings' form fields, by their labels. Each label also holds its hint, so the names match from their start. */
function settings(flow: Flow) {
  const main = flow.page.getByRole("main");
  return {
    main,
    organization: main.getByRole("textbox", { name: /^Azure DevOps organization/ }),
    projects: main.getByRole("textbox", { name: /^Azure DevOps projects/ }),
    repositories: main.getByRole("textbox", { name: /^GitHub repositories/ }),
    creationCutoff: main.getByRole("combobox", { name: /^Creation Cutoff/ }),
    runLimit: main.getByRole("spinbutton", { name: /^Run Limit/ }),
    readyTag: main.getByRole("textbox", { name: /^Ready Tag/ }),
    pollInterval: main.getByRole("spinbutton", { name: /^Poll Interval \(minutes\)/ }),
    chime: main.getByRole("checkbox", { name: /^Chime Plays a sound/ }),
    chimeInterval: main.getByRole("spinbutton", { name: /^Chime Interval \(minutes\)/ }),
    save: main.getByRole("button", { name: "Save", exact: true }),
    saved: main.getByText("Saved.", { exact: true }),
    unblocking: (type: string) => main.getByRole("group", { name: type, exact: true }),
  };
}

describe("Configure the Instance", () => {
  test("Settings sets the scope and the rest, Save keeps them across a reload and refreshes the Backlog", async () => {
    const flow = await flows.start();
    flow.ado.add(
      { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
      { id: 2, title: "Old login page", type: "User Story", state: "Active", project: "Web", createdAt: new Date(Date.now() - 60 * DAY_MS).toISOString() },
    );
    flow.github.add({ repo: "octo/web", number: 12, title: "Crash on save" });

    // 1. Open Settings. Nothing is configured yet, so no Unblocking States are offered.
    await flow.open("#/backlog");
    await flow.page.getByRole("navigation").getByRole("link", { name: "Settings" }).click();
    const form = settings(flow);
    await expect(form.main.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    await expect(form.main.getByText("Set an Azure DevOps organization and projects first.")).toBeVisible();

    // 2. Set everything.
    await form.organization.fill("contoso");
    await form.projects.fill("Web");
    await form.repositories.fill("octo/web");
    await form.creationCutoff.click();
    await flow.page.getByRole("option", { name: "Last 30 days" }).click();
    await expect(form.creationCutoff).toHaveText("Last 30 days");
    await form.runLimit.fill("3");
    await form.readyTag.fill("agent-ready");
    await form.pollInterval.fill("15");
    await expect(form.chime).toBeChecked();
    // Chime is on by default, with a Chime Interval of 2. Set the interval to 4, then turn Chime off, which disables the
    // interval but keeps its value.
    await form.chimeInterval.fill("4");
    await form.chime.uncheck();
    await expect(form.chimeInterval).toBeDisabled();
    await expect(form.chimeInterval).toHaveValue("4");

    // 3. Save. The scope changed, so the Backlog refreshes from the Trackers under the new scope.
    const listingsBefore = flow.ado.calls.filter(c => c.method === "listMyActiveWorkItems").length;
    await form.save.click();
    await expect(form.saved).toBeVisible();
    await flow.eventually(
      () => flow.ado.calls.filter(c => c.method === "listMyActiveWorkItems").length > listingsBefore,
      "the Backlog being refreshed from Azure DevOps",
    );
    await flow.eventually(() => flow.github.calls.some(c => c.method === "listMyActiveWorkItems"), "the Backlog being refreshed from GitHub");
    const saved = (await flow.get("/api/settings")).body;
    expectValue(saved).toMatchObject({
      organization: "contoso",
      projects: ["Web"],
      repositories: ["octo/web"],
      creationCutoff: { kind: "last", days: 30 },
      runLimit: 3,
      readyTag: "agent-ready",
      pollInterval: 15,
      chime: false,
      chimeInterval: 4,
    });

    // The values survive a reload.
    await flow.reload();
    const reloaded = settings(flow);
    await expect(reloaded.organization).toHaveValue("contoso");
    await expect(reloaded.projects).toHaveValue("Web");
    await expect(reloaded.repositories).toHaveValue("octo/web");
    await expect(reloaded.creationCutoff).toHaveText("Last 30 days");
    await expect(reloaded.runLimit).toHaveValue("3");
    await expect(reloaded.readyTag).toHaveValue("agent-ready");
    await expect(reloaded.pollInterval).toHaveValue("15");
    await expect(reloaded.chime).not.toBeChecked();
    await expect(reloaded.chimeInterval).toBeDisabled();
    await expect(reloaded.chimeInterval).toHaveValue("4");

    // The Backlog shows the new scope's Work Items, leaving out the one older than the Creation Cutoff.
    await flow.page.getByRole("navigation").getByRole("link", { name: "Board" }).click();
    const backlog = flow.page.getByRole("region", { name: "Backlog" });
    await expect(backlog.getByText("Login page", { exact: true })).toBeVisible();
    await expect(backlog.getByText("Crash on save", { exact: true })).toBeVisible();
    await expect(backlog.getByText("Old login page", { exact: true })).toHaveCount(0);
  });

  test("after the projects are saved, Unblocking States are ticked per type and saved", async () => {
    const flow = await flows.start();
    await flow.open("#/settings");
    const form = settings(flow);
    await expect(form.main.getByText("Set an Azure DevOps organization and projects first.")).toBeVisible();

    await form.organization.fill("contoso");
    await form.projects.fill("Web");
    await expect(form.unblocking("User Story")).toHaveCount(0); // offered from the saved projects, not unsaved edits
    await form.save.click();
    await expect(form.saved).toBeVisible();

    // 4. The saved project's types offer their States; those the process counts as done are ticked for good.
    // The field is one group named "Unblocking States" that keeps its hint, and each checkbox, the first included, is
    // named after its State alone.
    const field = form.main.getByRole("group", { name: "Unblocking States", exact: true });
    await expect(field).toBeVisible();
    await expect(field.getByText(/^Azure DevOps States, by type, in which a Predecessor no longer Blocks/)).toBeVisible();
    const userStory = field.getByRole("group", { name: "User Story", exact: true });
    const bug = field.getByRole("group", { name: "Bug", exact: true });
    await expect(userStory.getByRole("checkbox").first()).toHaveAccessibleName("New");
    await expect(userStory.getByRole("checkbox", { name: "New", exact: true })).not.toBeChecked();
    await expect(userStory.getByRole("checkbox", { name: "Resolved", exact: true })).toBeChecked();
    await expect(userStory.getByRole("checkbox", { name: "Resolved", exact: true })).toBeDisabled();
    await userStory.getByRole("checkbox", { name: "Active", exact: true }).check();
    await bug.getByRole("checkbox", { name: "Active", exact: true }).check();
    await form.save.click();
    await flow.eventually(
      async () => JSON.stringify((await flow.get("/api/settings")).body.unblockingStates) === JSON.stringify({ "User Story": ["Active"], Bug: ["Active"] }),
      "the Unblocking States being saved",
    );

    await flow.reload();
    const reloaded = settings(flow);
    await expect(reloaded.unblocking("User Story").getByRole("checkbox", { name: "Active", exact: true })).toBeChecked();
    await expect(reloaded.unblocking("Bug").getByRole("checkbox", { name: "Active", exact: true })).toBeChecked();
    await expect(reloaded.unblocking("Feature").getByRole("checkbox", { name: "Active", exact: true })).not.toBeChecked();
  });

  test("the Notifications section turns notifications on", async () => {
    const flow = await flows.start();
    await standInPushService(flow);
    await flow.open("#/settings");
    const notifications = settings(flow).main;
    await expect(notifications.getByRole("heading", { name: "Notifications" })).toBeVisible();
    await expect(notifications.getByText("Off.", { exact: true })).toBeVisible();

    // 5. Turn on notifications; the browser allows them when asked.
    await flow.notifications("granted");
    const subscribed = flow.page.waitForResponse(r => r.url().endsWith("/api/push/subscriptions") && r.request().method() === "POST");
    await notifications.getByRole("button", { name: "Turn on notifications" }).click();

    // This browser's subscription reaches the server, which can now push Sticky Notifications to it.
    expectValue((await subscribed).status()).toBe(201);

    await expect(notifications.getByText(/^On\. Runs that finish, fail or await approval notify you/)).toBeVisible();
    await expect(notifications.getByRole("button", { name: "Turn on notifications" })).toHaveCount(0);
  });
});
