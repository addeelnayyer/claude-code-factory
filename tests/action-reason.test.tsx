import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActionWithReason } from "../src/web/components/Hint.tsx";
import { TooltipProvider } from "../src/web/components/ui/tooltip.tsx";

const render = (reason: string | null, hint?: string) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <ActionWithReason reason={reason} hint={hint}>
        <button disabled={!!reason}>Retry</button>
      </ActionWithReason>
    </TooltipProvider>,
  );

describe("an action with a reason it's disabled", () => {
  test("shows the reason as text beside it, and is wrapped so its tooltip can still be focused", () => {
    const html = render("A Run is still going in this Bucket.");
    expect(html).toContain("A Run is still going in this Bucket.");
    expect(html).toMatch(/^<span[^>]*><span[^>]*tabindex="0"[^>]*><button disabled="">Retry<\/button><\/span>/);
  });

  test("an action that isn't disabled shows no reason text and isn't wrapped", () => {
    const html = render(null, "Delete this Bucket");
    expect(html).not.toContain("Delete this Bucket");
    expect(html).toMatch(/^<button[^>]*>Retry<\/button>$/);
  });
});
