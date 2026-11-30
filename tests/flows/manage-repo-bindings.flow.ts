// Flows: setup: Manage Repo Bindings.
import { expect as expectValue, describe, test } from "bun:test";
import { join } from "node:path";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

type Flow = Awaited<ReturnType<typeof flows.start>>;

/** A clone of the ADO repo, with the repo added to the fake ADO. */
function adoClone(flow: Flow, project: string, repo: string) {
  flow.ado.addRepo(project, repo);
  return flow.scratch().clone(`${repo}-clone`, `https://dev.azure.com/contoso/${project}/_git/${repo}`);
}

/** The Repo Binding's card in the list. */
const card = (flow: Flow, repo: string) => flow.page.getByRole("main").getByRole("listitem").filter({ hasText: repo });

describe("Manage Repo Bindings", () => {
  test("Add Repo Binding: with both Trackers, the Tracker comes first, then Project and Repo or Repository, then the paths", async () => {
    const flow = await flows.start();
    await flow.configure(["Web"], { repositories: ["octo/api"] });
    const webClone = adoClone(flow, "Web", "web-app");
    const apiClone = flow.scratch().clone("api-clone", "https://github.com/octo/api");
    const worktrees = join(flow.scratch().root, "worktrees");

    await flow.open("#/repo-bindings");
    await flow.page.getByRole("button", { name: "Add Repo Binding" }).click();

    await expect(flow.page.getByRole("heading", { name: "New Repo Binding" })).toBeVisible();
    await expect(flow.page.getByRole("combobox", { name: "Tracker" })).toHaveText("Azure DevOps");
    await flow.choose("Project", "Web");
    await flow.choose("Repo", "web-app");
    await flow.page.getByLabel("Local clone").fill(webClone);
    await expect(flow.page.getByLabel("Base branch")).toHaveValue("main");
    await flow.page.getByLabel("Worktree root").fill(worktrees);
    await flow.page.getByRole("button", { name: "Save" }).click();

    await expect(card(flow, "web-app")).toContainText("Web");
    await expect(card(flow, "web-app")).toContainText(webClone);

    await flow.page.getByRole("button", { name: "Add Repo Binding" }).click();
    await flow.choose("Tracker", "GitHub");
    await expect(flow.page.getByRole("combobox", { name: "Project" })).toBeHidden();
    await flow.choose("Repository", "octo/api");
    await flow.page.getByLabel("Local clone").fill(apiClone);
    await flow.page.getByLabel("Worktree root").fill(join(flow.scratch().root, "api-worktrees"));
    await flow.page.getByRole("button", { name: "Save" }).click();

    await expect(card(flow, "octo/api")).toContainText("GitHub");
    const saved = (await flow.get("/api/repo-bindings")).body as { tracker: string; project: string; repo: string; localPath: string }[];
    expectValue(saved.map(({ tracker, project, repo, localPath }) => ({ tracker, project, repo, localPath }))).toEqual([
      { tracker: "github", project: "octo/api", repo: "octo/api", localPath: apiClone },
      { tracker: "ado", project: "Web", repo: "web-app", localPath: webClone },
    ]);
  });

  test("Edit changes the project, repo and paths, but not the Tracker", async () => {
    const flow = await flows.start();
    await flow.configure(["Web", "Mobile"], { repositories: ["octo/api"] });
    const id = await flow.repoBinding("Web", "web-app");
    const mobileClone = adoClone(flow, "Mobile", "mobile-app");
    const worktrees = join(flow.scratch().root, "mobile-worktrees");

    await flow.open("#/repo-bindings");
    await card(flow, "web-app").getByRole("button", { name: "Edit" }).click();

    await expect(flow.page.getByRole("heading", { name: "Edit web-app" })).toBeVisible();
    await expect(flow.page.getByRole("combobox", { name: "Tracker" })).toBeHidden();
    await flow.choose("Project", "Mobile");
    await flow.choose("Repo", "mobile-app");
    await flow.page.getByLabel("Local clone").fill(mobileClone);
    await flow.page.getByLabel("Worktree root").fill(worktrees);
    await flow.page.getByRole("button", { name: "Save" }).click();

    await expect(card(flow, "mobile-app")).toContainText("Mobile");
    await expect(card(flow, "mobile-app")).toContainText(worktrees);
    await expect(card(flow, "web-app")).toBeHidden();
    const saved = (await flow.get("/api/repo-bindings")).body as object[];
    expectValue(saved).toEqual([
      { id, tracker: "ado", project: "Mobile", repo: "mobile-app", localPath: mobileClone, baseBranch: "main", worktreeRoot: worktrees },
    ]);
  });

  test("Delete asks with a native confirm, then removes the binding", async () => {
    const flow = await flows.start();
    await flow.configure(["Web"]);
    const clone = adoClone(flow, "Web", "web-app");
    const scratch = flow.scratch();
    const binding = { project: "Web", repo: "web-app", localPath: clone, baseBranch: "main", worktreeRoot: join(scratch.root, "worktrees") };
    expectValue((await flow.post("/api/repo-bindings", binding)).status).toBe(201);

    await flow.open("#/repo-bindings");
    const dismissed = flow.answerConfirm({ accept: false });
    await card(flow, "web-app").getByRole("button", { name: "Delete" }).click();
    expectValue(await dismissed).toBe(
      "Delete the Repo Binding for web-app? The local clone and worktrees are left alone.",
    );
    await expect(card(flow, "web-app")).toBeVisible();

    const accepted = flow.answerConfirm();
    await card(flow, "web-app").getByRole("button", { name: "Delete" }).click();
    await accepted;

    await expect(flow.page.getByText("No Repo Bindings yet. Add one for each repo that Pipelines will work in.")).toBeVisible();
    expectValue((await flow.get("/api/repo-bindings")).body).toEqual([]);
  });
});
