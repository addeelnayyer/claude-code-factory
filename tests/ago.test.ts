import { describe, expect, test } from "bun:test";
import { agoText } from "../src/web/components/Ago.tsx";

const at = "2026-11-06T10:00:00.000Z";
const after = (seconds: number) => Date.parse(at) + seconds * 1000;

describe("relative time", () => {
  test("reads just now under 45 seconds", () => {
    expect(agoText(at, after(0))).toBe("just now");
    expect(agoText(at, after(44))).toBe("just now");
  });

  test("reads minutes under an hour", () => {
    expect(agoText(at, after(45))).toBe("1 min ago");
    expect(agoText(at, after(4 * 60))).toBe("4 min ago");
  });

  test("reads hours and minutes under a day", () => {
    expect(agoText(at, after(3600))).toBe("1h 0m ago");
    expect(agoText(at, after(2 * 3600 + 5 * 60))).toBe("2h 5m ago");
    expect(agoText(at, after(23 * 3600 + 59 * 60))).toBe("23h 59m ago");
  });

  test("reads days from a day on", () => {
    expect(agoText(at, after(86_400))).toBe("1d ago");
    expect(agoText(at, after(3 * 86_400 + 7 * 3600))).toBe("3d ago");
  });

  test("rounding never shows 60 minutes", () => {
    expect(agoText(at, after(59 * 60 + 40))).toBe("1h 0m ago");
    expect(agoText(at, after(2 * 3600 + 59 * 60 + 40))).toBe("3h 0m ago");
    expect(agoText(at, after(23 * 3600 + 59 * 60 + 40))).toBe("1d ago");
  });

  test("a time in the future reads just now", () => {
    expect(agoText(at, after(-120))).toBe("just now");
  });
});
