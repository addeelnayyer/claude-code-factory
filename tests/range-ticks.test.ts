import { describe, expect, test } from "bun:test";
import { rangeTicked } from "../src/web/range-ticks.ts";

const sorted = (ticks: ReadonlySet<number>) => [...ticks].sort((a, b) => a - b);

describe("range ticks", () => {
  test("with no anchor, only the clicked strip changes", () => {
    expect(sorted(rangeTicked([1, 2, 3], new Set([1]), null, 3))).toEqual([1, 3]);
    expect(sorted(rangeTicked([1, 2, 3], new Set([1, 3]), null, 3))).toEqual([1]);
  });

  test("a forward range takes the state the clicked strip takes", () => {
    expect(sorted(rangeTicked([1, 2, 3, 4, 5], new Set(), 2, 4))).toEqual([2, 3, 4]);
  });

  test("a backward range does too", () => {
    expect(sorted(rangeTicked([1, 2, 3, 4, 5], new Set(), 4, 2))).toEqual([2, 3, 4]);
  });

  test("a range unticks when the clicked strip unticks, whatever the others were", () => {
    expect(sorted(rangeTicked([1, 2, 3, 4], new Set([2, 4]), 1, 4))).toEqual([]);
    expect(sorted(rangeTicked([1, 2, 3, 4], new Set([1, 3, 4]), 4, 3))).toEqual([1]);
  });

  test("ticks outside the list stay as they were", () => {
    expect(sorted(rangeTicked([1, 2, 3], new Set([7]), 1, 3))).toEqual([1, 2, 3, 7]);
  });

  test("an anchor no longer in the list acts as a plain click", () => {
    expect(sorted(rangeTicked([1, 2, 3], new Set([1]), 99, 2))).toEqual([1, 2]);
  });
});
