// Flows: Inbox and Board, flow 2, Answer a Question: a Run asks, and the Question dialog
// over every view Answers, Skips or Stops it, oldest first.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

/** AskUserQuestion's input: one single-select and one multi-select question. */
const ASKED = {
  questions: [
    {
      question: "Which database should we use?",
      header: "Database",
      multiSelect: false,
      options: [
        { label: "SQLite", description: "One file, no server." },
        { label: "Postgres", description: "A server we already run." },
      ],
    },
    {
      question: "Which checks should run?",
      header: "Checks",
      multiSelect: true,
      options: [
        { label: "Lint", description: "Style and obvious bugs." },
        { label: "Tests", description: "The unit tests." },
      ],
    },
  ],
};
const [DB, CHECKS] = ASKED.questions.map(q => q.question) as [string, string];

/**
 * Project Web with Work Items 1 "Login page" and 2 "Logout button", a Pipeline Features whose first Bucket is Analyze,
 * and Claude held so the test drives each Run.
 */
async function twoWorkItemsAndAnAnalyzeBucket() {
  const flow = await flows.start();
  flow.ado.add(
    { id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" },
    { id: 2, title: "Logout button", type: "Task", state: "Active", project: "Web" },
  );
  await flow.configure(["Web"]);
  await flow.post("/api/backlog/refresh");
  const repoBindingId = await flow.repoBinding("Web", "web-app");
  const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
  const [analyze] = await flow.addBuckets(pipelineId, ["Analyze", "=Closed"]);
  flow.claude.hold();

  /** Starts Work Item `id`'s Run in Analyze and has it ask ASKED; answers the Run and what the orchestrator decides. */
  async function ask(id: number) {
    await flow.put(`/api/work-items/${id}/placement`, { bucketId: analyze });
    const run = await flow.claude.nextRun();
    const before = (await flow.get("/api/board")).body.questions.length;
    const decision = run.ask("AskUserQuestion", ASKED);
    await flow.eventually(async () => (await flow.get("/api/board")).body.questions.length === before + 1, `#${id}'s Question never reached the board`);
    return { run, decision };
  }
  return { flow, ask };
}

describe("Answer a Question", () => {
  test("the Question dialog appears over the Board, and the answers, one given with Other, reach the Run", async () => {
    const { flow, ask } = await twoWorkItemsAndAnAnalyzeBucket();
    await flow.open("#/backlog");
    await expect(flow.page.getByRole("region", { name: "Backlog" })).toBeVisible();

    const { run, decision } = await ask(1);

    const dialog = flow.page.getByRole("alertdialog", { name: "Login page" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Claude is asking")).toBeVisible();
    await expect(dialog.getByText("1 of 1")).toBeVisible();
    const send = dialog.getByRole("button", { name: "Send answers" });
    await expect(send).toBeDisabled();
    await expect(dialog.getByText("Answer every question to send.")).toBeVisible();

    const database = dialog.getByRole("group", { name: new RegExp(DB.replace("?", "\\?")) });
    await database.getByRole("radio", { name: /^Other/ }).check();
    await database.getByLabel(`Other answer to ${DB}`).fill("DuckDB");
    const checks = dialog.getByRole("group", { name: new RegExp(CHECKS.replace("?", "\\?")) });
    await checks.getByRole("checkbox", { name: /^Lint/ }).check();
    await checks.getByRole("checkbox", { name: /^Tests/ }).check();
    await send.click();

    await expect(dialog).toBeHidden();
    expectValue(await decision).toEqual({
      behavior: "allow",
      updatedInput: { questions: ASKED.questions, answers: { [DB]: "DuckDB", [CHECKS]: "Lint, Tests" } },
    });
    run.succeed();
    await flow.settledRun(1);
  });
  test("over Repo Bindings, an open Arrivals dialog stands aside for the Question and comes back once it's Skipped with a note", async () => {
    const { flow, ask } = await twoWorkItemsAndAnAnalyzeBucket();
    await flow.open("#/repo-bindings");
    flow.ado.add({ id: 3, title: "Signup form", type: "Task", state: "Active", project: "Web" });
    await flow.post("/api/backlog/refresh");
    const arrivals = flow.page.getByRole("dialog", { name: "1 Arrival" });
    await expect(arrivals).toBeVisible();

    const { run, decision } = await ask(1);

    const dialog = flow.page.getByRole("alertdialog", { name: "Login page" });
    await expect(dialog).toBeVisible();
    await expect(arrivals).toBeHidden();
    await dialog.getByRole("button", { name: "Skip…" }).click();
    await dialog.getByRole("button", { name: "Back to answering" }).click();
    await expect(dialog.getByRole("button", { name: "Send answers" })).toBeVisible();
    await dialog.getByRole("button", { name: "Skip…" }).click();
    await dialog.getByLabel(/Skip without answering/).fill("Wait for QA.");
    await dialog.getByRole("button", { name: "Skip question" }).click();

    await expect(dialog).toBeHidden();
    await expect(arrivals).toBeVisible();
    expectValue(await decision).toEqual({ behavior: "deny", message: "The user declined to answer. Their note: Wait for QA.\nUse your best judgement." });
    run.succeed();
    await flow.settledRun(1);
  });

  test("Stop Run stops the asking Run", async () => {
    const { flow, ask } = await twoWorkItemsAndAnAnalyzeBucket();
    await flow.open("#/backlog");
    const { run } = await ask(1);

    const dialog = flow.page.getByRole("alertdialog", { name: "Login page" });
    await dialog.getByRole("button", { name: "■ Stop Run" }).click();

    await run.stopRequested;
    run.exit();
    expectValue(await flow.settledRun(1)).toMatchObject({ status: "stopped" });
    await expect(dialog).toBeHidden();
  });

  test("with several pending Questions, each appears oldest first until none are left and the dialog closes", async () => {
    const { flow, ask } = await twoWorkItemsAndAnAnalyzeBucket();
    await flow.open("#/backlog");
    const first = await ask(1);
    const second = await ask(2);

    const login = flow.page.getByRole("alertdialog", { name: "Login page" });
    await expect(login).toBeVisible();
    await expect(login.getByText("1 of 2")).toBeVisible();
    await login.getByRole("button", { name: "Skip…" }).click();
    await login.getByRole("button", { name: "Skip question" }).click();

    const logout = flow.page.getByRole("alertdialog", { name: "Logout button" });
    await expect(logout).toBeVisible();
    await expect(logout.getByText("1 of 1")).toBeVisible();
    expectValue(await first.decision).toEqual({ behavior: "deny", message: "The user declined to answer.\nUse your best judgement." });
    await logout.getByRole("button", { name: "Skip…" }).click();
    await logout.getByRole("button", { name: "Skip question" }).click();

    await expect(logout).toBeHidden();
    await expect(flow.page.getByRole("alertdialog")).toHaveCount(0);
    expectValue(await second.decision).toMatchObject({ behavior: "deny" });
    first.run.succeed();
    second.run.succeed();
    await flow.settledRun(1);
    await flow.settledRun(2);
  });
});
