// Flows: Inbox and Board, flow 6, Watch and steer a Run: click a card to open the
// drawer, watch the live Transcript and Run History totals, Nudge the running Run Next or Now and withdraw a waiting
// Nudge, Allow or Deny its approval requests, and Stop it.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

/**
 * Project Web with Work Item 1 "Login page" in Bucket Analyze of Pipeline Features, its Run held for the test to drive,
 * and the Board open with the card clicked, so its drawer is open.
 */
async function loginPageRunningWithItsDrawerOpen() {
  const flow = await flows.start();
  flow.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
  await flow.configure(["Web"]);
  await flow.post("/api/backlog/refresh");
  const repoBindingId = await flow.repoBinding("Web", "web-app");
  const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
  const [analyze] = await flow.addBuckets(pipelineId, ["Analyze", "=Closed"]);
  flow.claude.hold();
  await flow.put("/api/work-items/1/placement", { bucketId: analyze });
  const run = await flow.claude.nextRun();

  await flow.open("#/backlog");
  await flow.page.getByRole("article").filter({ hasText: "Login page" }).click();
  const drawer = flow.page.getByRole("dialog", { name: "Login page" });
  await expect(drawer).toBeVisible();
  const transcript = drawer.getByRole("tabpanel", { name: /^Analyze/ });
  return { flow, run, drawer, transcript };
}

describe("Watch and steer a Run", () => {
  test("clicking a card opens its drawer, where the Transcript and the Run History totals follow the Run live", async () => {
    const { flow, run, drawer, transcript } = await loginPageRunningWithItsDrawerOpen();

    await expect(drawer.getByText(/across 1 Run$/)).toBeVisible();
    await expect(drawer.getByText("· 0 tokens")).toHaveCount(2);

    run.say("m-1", "Looking around the login code.", { input_tokens: 1000, output_tokens: 500 });

    await expect(transcript.getByText("Looking around the login code.")).toBeVisible();
    // The totals line and the Run's own details each count the tokens.
    await expect(drawer.getByText("· 1.5K tokens")).toHaveCount(2);
    await expect(transcript.getByText("· 1.5K tokens")).toBeVisible();
    run.succeed();
    await flow.settledRun(1);
  });

  test("while it runs, a Next Nudge waits for the tool call under way and can be withdrawn, and Next and Now Nudges reach the Run", async () => {
    const { flow, run, transcript } = await loginPageRunningWithItsDrawerOpen();
    run.call("t-1", "Bash", { command: "bun test" });
    await expect(transcript.getByText("Running bun test")).toBeVisible();
    const box = transcript.getByRole("textbox", { name: "Nudge" });
    const mark = (state: string) => transcript.getByText(state, { exact: true });

    await box.fill("Run only tests/a.test.ts.");
    await transcript.getByRole("button", { name: "Send Next" }).click();
    // In the Transcript, not the Nudge box, which may still hold the text until the send lands.
    await expect(transcript.getByRole("log", { name: "Transcript" }).getByText("Run only tests/a.test.ts.")).toBeVisible();
    await expect(mark("waiting")).toBeVisible();
    await expect(box).toHaveValue("");
    await transcript.getByRole("button", { name: "Withdraw" }).click();
    await expect(mark("withdrawn")).toBeVisible();
    await expect(mark("waiting")).toHaveCount(0);
    await expect(transcript.getByRole("button", { name: "Withdraw" })).toHaveCount(0);

    await box.fill("Prefer the v2 endpoint.");
    await box.press("Enter");
    await expect(mark("waiting")).toBeVisible();

    await transcript.getByRole("radiogroup", { name: "When Claude hears it" }).getByRole("radio", { name: "Now" }).click();
    await box.fill("Stop, wrong module.");
    await transcript.getByRole("button", { name: "Send Now" }).click();
    expectValue(await run.nextMessage(5000)).toEqual({ text: "Stop, wrong module.", timing: "now" });
    await expect(mark("now")).toBeVisible();
    await expect(mark("heard")).toHaveCount(1);
    await expect(mark("waiting")).toBeVisible(); // the Next Nudge still waits for bun test

    run.returned("t-1");
    expectValue(await run.nextMessage(5000)).toEqual({ text: "Prefer the v2 endpoint.", timing: "next" });
    await expect(mark("heard")).toHaveCount(2);
    await expect(mark("waiting")).toHaveCount(0);
    expectValue(run.messages).toEqual([
      { text: "Stop, wrong module.", timing: "now" },
      { text: "Prefer the v2 endpoint.", timing: "next" },
    ]);
    run.succeed();
    await flow.settledRun(1);
  });

  test("Approve and Deny on its approval requests reach the Run", async () => {
    const { flow, run, drawer } = await loginPageRunningWithItsDrawerOpen();
    const request = drawer.getByText("Claude wants to use");

    const pushed = run.ask("Bash", { command: "git push origin feature" });
    await expect(request).toBeVisible();
    await expect(drawer.getByText("+ Bash(git push origin feature)")).toBeVisible();
    await expect(drawer.getByRole("tab", { name: "Analyze · awaiting approval" })).toBeVisible();
    await drawer.getByRole("button", { name: "Allow" }).click();
    expectValue(await pushed).toMatchObject({ behavior: "allow" });
    await expect(request).toBeHidden();
    await expect(drawer.getByRole("tab", { name: "Analyze · running" })).toBeVisible();

    const removed = run.ask("Bash", { command: "rm -rf build" });
    await expect(drawer.getByText("+ Bash(rm -rf build)")).toBeVisible();
    await drawer.getByRole("button", { name: "Deny" }).click();
    expectValue(await removed).toMatchObject({ behavior: "deny" });
    await expect(request).toBeHidden();
    run.succeed();
    await flow.settledRun(1);
  });

  test("Stop stops the Run, and its status shows stopped", async () => {
    const { flow, run, drawer } = await loginPageRunningWithItsDrawerOpen();
    run.say("m-1", "Looking around the login code.");

    await drawer.getByRole("button", { name: "■ Stop" }).click();
    await expect(drawer.getByRole("button", { name: "Stopping…" })).toBeDisabled();
    await run.stopRequested;
    run.exit();

    await expect(drawer.getByRole("tab", { name: "Analyze · stopped" })).toBeVisible();
    await expect(drawer.getByRole("tabpanel", { name: "Analyze · stopped" }).getByText("Stopped.")).toBeVisible();
    await expect(drawer.getByRole("button", { name: /Stop/ })).toHaveCount(0);
    await expect(drawer.getByRole("textbox", { name: "Nudge" })).toHaveCount(0);
    expectValue(await flow.settledRun(1)).toMatchObject({ status: "stopped" });
  });
});
