// Inbox and Board, flow 5: Move a Work Item by hand. Cards are dragged with the mouse,
// the way the user does it, from the card found by its title onto the Bucket found by its name.
import { expect as expectValue, describe, test } from "bun:test";
import type { Locator } from "@playwright/test";
import { expect, useFlows, type Flow } from "./support/flow.ts";

const flows = useFlows();

type WorkItems = Parameters<Flow["ado"]["add"]>;
const LOGIN: WorkItems[number] = { id: 101, title: "Login page", type: "User Story", state: "Active", project: "Web" };

/** The board with `items` in the Backlog and a Pipeline "Features": a Prompt Bucket "Analyze", then a Status Bucket "Resolved". */
async function board({ items = [LOGIN], runLimit = 10 }: { items?: WorkItems; runLimit?: number } = {}) {
  const flow = await flows.start();
  flow.ado.add(...items);
  await flow.configure(["Web"], { runLimit });
  await flow.post("/api/backlog/refresh");
  const repoBindingId = await flow.repoBinding("Web", "web-app");
  const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
  await flow.addBuckets(pipelineId, ["Analyze", "=Resolved"]);
  await flow.open("#/backlog");

  const pipeline = flow.page.getByRole("region", { name: "Features" });
  return {
    flow,
    backlog: flow.page.getByRole("region", { name: "Backlog" }),
    bucket: (name: string) => pipeline.getByRole("group", { name }),
    /** A card, by its title, in `where`. */
    card: (where: Locator, title: string) => where.getByRole("article").filter({ hasText: title }),
  };
}

/** Picks up `card` and holds it over `over` without dropping it; answers a function that drops it there. */
async function pickUp(flow: Flow, card: Locator, over: Locator) {
  await card.hover();
  await flow.page.mouse.down();
  await over.hover();
  await over.hover({ position: { x: 10, y: 10 } }); // a second move, so the drag is over the Bucket for sure
  return () => flow.page.mouse.up();
}

describe("Move a Work Item by hand", () => {
  test("a card dragged from the Backlog onto the first Bucket starts a Run, and from there onto the next sets the State", async () => {
    const { flow, backlog, bucket, card } = await board();
    flow.claude.hold();

    await card(backlog, "Login page").dragTo(bucket("Analyze"));

    const run = await flow.claude.nextRun();
    expectValue(run.spec.prompt).toContain("Analyze");
    await expect(card(bucket("Analyze"), "Login page").getByText("running")).toBeVisible();
    await expect(card(backlog, "Login page")).toHaveCount(0);

    // A finished Run advances on its own; a failed one leaves the Work Item for the user to move on.
    run.exit("Claude crashed");
    await expect(card(bucket("Analyze"), "Login page").getByText("failed")).toBeVisible();

    await card(bucket("Analyze"), "Login page").dragTo(bucket("Resolved"));

    await expect(card(bucket("Resolved"), "Login page")).toBeVisible();
    await expect(card(bucket("Analyze"), "Login page")).toHaveCount(0);
    await flow.eventually(() => flow.ado.stateWrites.some(w => w.id === 101 && w.state === "Resolved"), "Resolved written to ADO");
    await expect(card(bucket("Resolved"), "Login page").getByText("Resolved", { exact: true })).toBeVisible();
  });

  test("while dragging, a Bucket that would refuse the card says why, and the card drops where it can go", async () => {
    const { flow, backlog, bucket, card } = await board();
    // Held, so the card stays in Analyze rather than advancing as soon as its Run finishes.
    flow.claude.hold();
    const refusal = "Work Items enter Features at its first Bucket, Analyze.";
    await expect(bucket("Resolved").getByText(refusal)).toHaveCount(0);

    const drop = await pickUp(flow, card(backlog, "Login page"), bucket("Analyze"));

    await expect(bucket("Resolved").getByText(refusal)).toBeVisible();
    await expect(bucket("Analyze").getByText(refusal)).toHaveCount(0);

    await drop();

    await expect(card(bucket("Analyze"), "Login page")).toBeVisible();
    await expect(bucket("Resolved").getByText(refusal)).toHaveCount(0);
  });

  test("a Blocked Work Item from the Backlog asks to move anyway: declining leaves it, confirming moves it", async () => {
    const { flow, backlog, bucket, card } = await board({
      items: [
        { ...LOGIN, predecessors: [102] },
        { id: 102, title: "Auth service", type: "Task", state: "Active", project: "Web", assignedTo: "someone@example.com" },
      ],
    });
    // Held, so once confirmed the card stays in Analyze rather than advancing as soon as its Run finishes.
    flow.claude.hold();

    const declined = flow.answerConfirm({ accept: false });
    await card(backlog, "Login page").dragTo(bucket("Analyze"));
    expectValue(await declined).toContain("Move it into the Pipeline anyway?");
    expectValue(await declined).toContain("#102 Auth service");

    await expect(card(backlog, "Login page")).toBeVisible();
    await expect(card(bucket("Analyze"), "Login page")).toHaveCount(0);
    expectValue(flow.claude.specs).toHaveLength(0);

    const confirmed = flow.answerConfirm();
    await card(backlog, "Login page").dragTo(bucket("Analyze"));
    expectValue(await confirmed).toContain("Move it into the Pipeline anyway?");

    await expect(card(bucket("Analyze"), "Login page")).toBeVisible();
    await expect(card(backlog, "Login page")).toHaveCount(0);
  });

  test("entering a Prompt Bucket with no free slot queues the Run, shown waiting", async () => {
    const { flow, backlog, bucket, card } = await board({
      runLimit: 1,
      items: [LOGIN, { id: 103, title: "Signup page", type: "User Story", state: "Active", project: "Web" }],
    });
    flow.claude.hold();
    await card(backlog, "Login page").dragTo(bucket("Analyze"));
    const first = await flow.claude.nextRun();
    await expect(card(bucket("Analyze"), "Login page").getByText("running")).toBeVisible();

    await card(backlog, "Signup page").dragTo(bucket("Analyze"));

    await expect(card(bucket("Analyze"), "Signup page").getByText("waiting")).toBeVisible();
    expectValue(flow.claude.specs).toHaveLength(1);

    // Once the slot frees, the queued Run starts.
    first.exit("Claude crashed");
    const second = await flow.claude.nextRun();
    await expect(card(bucket("Analyze"), "Signup page").getByText("running")).toBeVisible();
    second.exit("Claude crashed");
    await expect(card(bucket("Analyze"), "Signup page").getByText("failed")).toBeVisible();
  });

  test("a refused drop shows its reason in the bottom banner, which then goes away", async () => {
    const { flow, backlog, bucket, card } = await board();

    await card(backlog, "Login page").dragTo(bucket("Resolved"));

    const banner = flow.page.getByRole("alert").filter({ hasText: "Work Items enter Features at its first Bucket, Analyze." });
    await expect(banner).toBeVisible();
    await expect(card(backlog, "Login page")).toBeVisible();
    await expect(card(bucket("Resolved"), "Login page")).toHaveCount(0);
    expectValue(flow.ado.stateWrites).toHaveLength(0);

    await expect(banner).toBeHidden({ timeout: 8_000 }); // it shows for 5 seconds
  });
});
