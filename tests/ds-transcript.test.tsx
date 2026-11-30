// The design system's Transcript entries (ds/Transcript.tsx), rendered to static markup: what each entry says in words
// and what can be done with it, never its colours (#298's Testing Decisions). Following the Run live is driven in a
// browser by the flow tests.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TranscriptEntry } from "../src/server/transcript.ts";
import { TranscriptEntries } from "../src/web/components/ds/Transcript.tsx";
import { TooltipProvider } from "../src/web/components/ui/tooltip.tsx";

const render = (entries: TranscriptEntry[], workItemId?: number) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <TranscriptEntries entries={entries} workItemId={workItemId} />
    </TooltipProvider>,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const nudge = (state: "waiting" | "heard"): TranscriptEntry => ({ kind: "nudge", key: "n-1", id: 1, text: "Prefer the v2 endpoint.", timing: "next", state });

describe("a Transcript's entries", () => {
  test("a waiting Nudge on a Work Item's Run says so and can be withdrawn; a heard one can't", () => {
    expect(text(render([nudge("waiting")], 1))).toBe("Prefer the v2 endpoint. Withdraw waiting");
    expect(text(render([nudge("heard")], 1))).toBe("Prefer the v2 endpoint. heard");
    // Without its Work Item, as in a Run of its own, there's nothing to withdraw it from.
    expect(text(render([nudge("waiting")]))).toBe("Prefer the v2 endpoint. waiting");
  });

  test("the end says how the Run went: finished with its time and tokens, or failed with why", () => {
    expect(text(render([{ kind: "end", key: "e", outcome: "finished", durationMs: 65_000, tokens: 1500 }]))).toBe("Finished · 1m 5s · 1.5K tokens");
    expect(text(render([{ kind: "end", key: "e", outcome: "failed", reason: "Stopped." }]))).toBe("Stopped.");
  });

  test("a tool row summarises its calls and counts the lines its edits added and removed", () => {
    const html = render([
      {
        kind: "tools",
        key: "t-1",
        summary: "Edited login.ts",
        failed: false,
        interrupted: false,
        changes: { added: 1, removed: 1 },
        calls: [],
      },
    ]);
    expect(text(html)).toBe("Edited login.ts +1 −1 ›");
  });
});
