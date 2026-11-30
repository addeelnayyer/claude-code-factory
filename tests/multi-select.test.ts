import { describe, expect, test } from "bun:test";
import { summarize } from "../src/web/components/MultiSelect.tsx";

describe("multi-select", () => {
  test("the trigger names the first choice and counts the rest", () => {
    expect(summarize("State", [])).toBe("All states");
    expect(summarize("State", ["Active"])).toBe("State: Active");
    expect(summarize("State", ["Active", "New"])).toBe("State: Active, +1");
    expect(summarize("State", ["Active", "New", "Resolved"])).toBe("State: Active, +2");
  });

  test("the trigger says what choosing none means, when that isn't no filter", () => {
    expect(summarize("Related", [], "None")).toBe("None");
    expect(summarize("Related", ["#20 Add remember me"], "None")).toBe("Related: #20 Add remember me");
  });
});
