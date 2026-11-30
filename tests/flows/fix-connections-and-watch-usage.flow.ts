// Flows: Inbox and Board, 11. Fix connections and watch usage.
import { expect as expectValue, describe, test } from "bun:test";
import { azLoginCommand } from "../../src/server/ado/credentials.ts";
import { signInCommand } from "../../src/server/claude/sign-in.ts";
import { expect, useFlows, type Flow } from "./support/flow.ts";

const flows = useFlows();

const nav = (flow: Flow) => flow.page.getByRole("navigation");
/** A lamp in the Nav, by what it says: "Claude", "Claude signed out", "ADO refused", … */
const lamp = (flow: Flow, name: string) => nav(flow).getByRole("button", { name, exact: true });
/** A Usage Limit gauge in the Nav, by its window: "Week" or "5h". */
const gauge = (flow: Flow, window: string) => nav(flow).getByRole("group", { name: window, exact: true });
/** The open connection popover. */
const popover = (flow: Flow) => flow.page.getByRole("dialog");

/** Lets the page read what it copies. */
async function allowClipboard(flow: Flow) {
  await flow.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: flow.origin });
}
const clipboard = (flow: Flow) => flow.page.evaluate(() => navigator.clipboard.readText());

/** A Work Item in an Analyze Bucket of a Features Pipeline, not yet placed; answers the Bucket's id. */
async function analyzeBucket(flow: Flow) {
  flow.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await flow.configure(["Web"]);
  await flow.post("/api/backlog/refresh");
  const repoBindingId = await flow.repoBinding("Web", "web-app");
  const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
  const [analyze] = await flow.addBuckets(pipelineId, ["Analyze"]);
  return analyze!;
}

const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;
const usage = (status: string, sevenDay: number, fiveHour: number) => ({
  status,
  unifiedWindows: { seven_day: { utilization: sevenDay, resetsAt: inAnHour() }, five_hour: { utilization: fiveHour, resetsAt: inAnHour() } },
});

describe("Fix connections and watch usage", () => {
  test("Claude signed out lights its lamp; the popover offers the sign-in command to copy, and Check again clears it", async () => {
    const flow = await flows.start();
    await allowClipboard(flow);
    await flow.open();
    await expect(lamp(flow, "Claude")).toBeVisible();

    flow.signIn.outcome = { condition: "signed-out", error: "Not logged in · Please run /login" };
    await flow.post("/api/claude-connection/check");
    await expect(lamp(flow, "Claude signed out")).toBeVisible();

    await lamp(flow, "Claude signed out").click();
    await expect(popover(flow).getByText("Claude Code: Signed out")).toBeVisible();
    await expect(popover(flow).getByText("Not logged in · Please run /login")).toBeVisible();
    await expect(popover(flow).getByText("New Runs wait in the queue", { exact: false })).toBeVisible();
    await expect(popover(flow).getByText(signInCommand(), { exact: true })).toBeVisible();
    await popover(flow).getByRole("button", { name: "Copy" }).click();
    await expect(popover(flow).getByRole("button", { name: "Copied" })).toBeVisible();
    expectValue(await clipboard(flow)).toBe(signInCommand());

    flow.signIn.outcome = { condition: "connected" };
    await popover(flow).getByRole("button", { name: "Check again" }).click();

    await expect(lamp(flow, "Claude")).toBeVisible();
    await expect(lamp(flow, "Claude signed out")).toHaveCount(0);
    await expect(popover(flow).getByText("Claude Code: Connected")).toBeVisible();
  });

  test("Claude refusing lights its lamp as refused", async () => {
    const flow = await flows.start();
    await flow.open();
    await expect(lamp(flow, "Claude")).toBeVisible();

    flow.signIn.outcome = { condition: "refused", error: "Your organization has disabled Claude Code." };
    await flow.post("/api/claude-connection/check");

    await expect(lamp(flow, "Claude refused")).toBeVisible();
  });

  test("ADO refusing lights its lamp; the popover offers the fix to copy, and Check again clears it once ADO answers", async () => {
    const flow = await flows.start();
    await allowClipboard(flow);
    await flow.configure(["Web"]);
    await flow.open();
    await expect(lamp(flow, "ADO")).toBeVisible();

    flow.ado.failWith("TF400813: The user is not authorized to access this resource.", "rejected");
    await flow.post("/api/tracker-connections/ado/check");
    await expect(lamp(flow, "ADO refused")).toBeVisible();

    await lamp(flow, "ADO refused").click();
    await expect(popover(flow).getByText("Azure DevOps: Refused")).toBeVisible();
    await expect(popover(flow).getByText("TF400813: The user is not authorized to access this resource.")).toBeVisible();
    await expect(popover(flow).getByText(azLoginCommand(), { exact: true })).toBeVisible();
    await popover(flow).getByRole("button", { name: "Copy" }).click();
    await expect(popover(flow).getByRole("button", { name: "Copied" })).toBeVisible();
    expectValue(await clipboard(flow)).toBe(azLoginCommand());

    flow.ado.failWith(null);
    await popover(flow).getByRole("button", { name: "Check again" }).click();

    await expect(lamp(flow, "ADO")).toBeVisible();
    await expect(lamp(flow, "ADO refused")).toHaveCount(0);
    await expect(popover(flow).getByText("through az")).toBeVisible();
  });

  test("GitHub signed out lights its lamp, with both ways to sign in, and Check again clears it", async () => {
    const flow = await flows.start();
    await flow.configure([], { organization: "", repositories: ["octo/api"] });
    await flow.open();
    await expect(lamp(flow, "GitHub")).toBeVisible();

    flow.github.failWith("Not signed in to GitHub.", "signed-out");
    await flow.post("/api/tracker-connections/github/check");
    await expect(lamp(flow, "GitHub signed out")).toBeVisible();

    await lamp(flow, "GitHub signed out").click();
    await expect(popover(flow).getByText("Run one of these in a terminal, then check again:")).toBeVisible();
    await expect(popover(flow).getByText("gh auth login", { exact: true })).toBeVisible();
    await expect(popover(flow).getByRole("button", { name: "Copy" })).toHaveCount(2);

    flow.github.failWith(null);
    await popover(flow).getByRole("button", { name: "Check again" }).click();

    await expect(lamp(flow, "GitHub")).toBeVisible();
  });

  test("while Claude is signed out a new Run waits in the queue, and starts on its own once Claude is back", async () => {
    const flow = await flows.start();
    const analyze = await analyzeBucket(flow);
    flow.signIn.outcome = { condition: "signed-out", error: "Not logged in · Please run /login" };
    await flow.post("/api/claude-connection/check");
    flow.claude.hold();

    await flow.put("/api/work-items/1/placement", { bucketId: analyze });
    await flow.open("#/work-item/1");

    const drawer = flow.page.getByRole("dialog", { name: "Login page" });
    await expect(drawer.getByRole("tabpanel", { name: "Analyze · waiting" })).toBeVisible();
    expectValue(flow.claude.live).toBe(0);

    flow.signIn.outcome = { condition: "connected" };
    await flow.page.keyboard.press("Escape");
    await lamp(flow, "Claude signed out").click();
    await popover(flow).getByRole("button", { name: "Check again" }).click();

    const run = await flow.claude.nextRun();
    await flow.page.keyboard.press("Escape");
    await expect(lamp(flow, "Claude")).toBeVisible();
    await flow.open("#/work-item/1");
    await expect(drawer.getByRole("tabpanel", { name: "Analyze · running" })).toBeVisible();
    run.succeed();
  });

  test("the Usage Limit meter shows each window's percentage, and Limited at the cap, as a Run reports it", async () => {
    const flow = await flows.start();
    const analyze = await analyzeBucket(flow);
    flow.claude.hold();
    await flow.open();
    await expect(nav(flow).getByText("Usage: no reading yet")).toBeVisible();

    await flow.put("/api/work-items/1/placement", { bucketId: analyze });
    const run = await flow.claude.nextRun();

    run.reportUsageLimit(usage("allowed", 0.5, 0.42));
    await expect(gauge(flow, "Week")).toContainText("50%");
    await expect(gauge(flow, "5h")).toContainText("42%");
    await expect(nav(flow).getByText("Limited", { exact: true })).toHaveCount(0);

    // At 80% the gauge turns to caution, by colour alone: only its percentage can be checked.
    run.reportUsageLimit(usage("allowed", 0.5, 0.8));
    await expect(gauge(flow, "5h")).toContainText("80%");
    await expect(gauge(flow, "Week")).toContainText("50%");
    await expect(nav(flow).getByText("Limited", { exact: true })).toHaveCount(0);

    run.reportUsageLimit(usage("rejected", 0.6, 1));
    await expect(nav(flow).getByText("Limited", { exact: true })).toBeVisible();
    await expect(gauge(flow, "5h")).toContainText("100%");
    await expect(gauge(flow, "Week")).toContainText("60%");
    await gauge(flow, "Week").hover();
    await expect(flow.page.getByRole("tooltip")).toContainText("Claude reports the plan as limited (rejected)");
    run.succeed();
  });
});
