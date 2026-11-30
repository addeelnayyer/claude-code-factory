import { describe, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows();

describe("Board", () => {
  test("a Work Item in the Tracker shows in the Backlog after going to the Board from the Nav", async () => {
    const flow = await flows.start();
    flow.ado.add({ id: 101, title: "Login page", type: "User Story", state: "Active", project: "Web" });
    await flow.configure(["Web"]);
    await flow.post("/api/backlog/refresh");

    await flow.open("#/inbox");
    await flow.page.getByRole("navigation").getByRole("link", { name: "Board" }).click();

    await expect(flow.page.getByRole("region", { name: "Backlog" }).getByText("Login page")).toBeVisible();
  });
});
