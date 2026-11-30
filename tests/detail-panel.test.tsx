// The Detail panel (ADR 0013): the width it remembers per viewer, and what it is to assistive technology, rendered to
// static markup. Closing, focus and the list beside it are driven in a browser by the flow tests once screens adopt it.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DetailPanel, DetailSection, rememberWidth, restoreWidth } from "../src/web/components/ds/DetailPanel.tsx";
import { TooltipProvider } from "../src/web/components/ui/tooltip.tsx";
import { memoryStorage, storageWith, throwing } from "./support/storage.ts";

describe("the Detail panel's width", () => {
  test("is 440px until the viewer resizes it", () => {
    expect(restoreWidth(memoryStorage())).toBe(440);
  });

  test("is kept across reloads", () => {
    const storage = memoryStorage();
    rememberWidth(storage, 600);
    expect(restoreWidth(storage)).toBe(600);
  });

  test("falls back to 440px when browser storage is unavailable", () => {
    expect(restoreWidth(throwing)).toBe(440);
    expect(() => rememberWidth(throwing, 600)).not.toThrow();
  });

  test("falls back to 440px when what was saved isn't a width", () => {
    expect(restoreWidth(storageWith("wide"))).toBe(440);
  });

  test("stays between 440 and 720px, whatever was saved", () => {
    expect(restoreWidth(storageWith("200"))).toBe(440);
    expect(restoreWidth(storageWith("1200"))).toBe(720);
    const storage = memoryStorage();
    rememberWidth(storage, 900);
    expect(restoreWidth(storage)).toBe(720);
  });
});

const render = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>);
const opening = (html: string) => html.match(/^<[a-z]+[^>]*>/)![0];
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("the Detail panel to assistive technology", () => {
  test("for a Work Item, is a non-modal dialog named by its title", () => {
    const html = render(
      <DetailPanel role="dialog" title="Login page" onClose={() => {}}>
        <p>Body</p>
      </DetailPanel>,
    );
    const panel = opening(html);
    expect(panel).toContain('role="dialog"');
    expect(panel).not.toContain("aria-modal");
    const titleId = panel.match(/aria-labelledby="([^"]+)"/)![1]!;
    expect(text(html.match(new RegExp(`<h2[^>]*id="${titleId}"[^>]*>(.*?)</h2>`))![1]!)).toBe("Login page");
  });

  test("as a side panel, is a complementary region with the name it's given", () => {
    const panel = opening(
      render(
        <DetailPanel role="complementary" label="Details of #7" title="Add saved filters" onClose={() => {}}>
          <p>Body</p>
        </DetailPanel>,
      ),
    );
    expect(panel).toContain('role="complementary"');
    expect(panel).toContain('aria-label="Details of #7"');
    expect(panel).not.toContain("aria-labelledby");
  });

  test("can take focus when it opens only if asked to, as a Work Item's does, whose strips can't be tabbed to", () => {
    const panel = (autoFocus: boolean) =>
      opening(
        render(
          <DetailPanel role="dialog" title="Login page" autoFocus={autoFocus} onClose={() => {}}>
            <p>Body</p>
          </DetailPanel>,
        ),
      );
    expect(panel(true)).toContain('tabindex="-1"');
    expect(panel(false)).not.toContain("tabindex");
  });

  test("has a close button, and a resize handle at the remembered width", () => {
    const storage = memoryStorage();
    rememberWidth(storage, 600);
    const html = render(
      <DetailPanel role="dialog" title="Login page" onClose={() => {}} storage={storage}>
        <p>Body</p>
      </DetailPanel>,
    );
    expect(html).toMatch(/<button[^>]*aria-label="Close"/);
    const handle = html.match(/<[a-z]+[^>]*role="separator"[^>]*>/)![0];
    expect(handle).toContain('aria-label="Resize panel"');
    expect(handle).toContain('aria-orientation="vertical"');
    expect(handle).toContain('aria-valuemin="440"');
    expect(handle).toContain('aria-valuemax="720"');
    expect(handle).toContain('aria-valuenow="600"');
    expect(handle).toContain('tabindex="0"');
  });

  test("shows its identity line, title, status and actions in the header, then its sections", () => {
    const html = render(
      <DetailPanel role="dialog" identity="Web › Build" title="Login page" status={<span>running</span>} actions={<button>Stop</button>} onClose={() => {}}>
        <DetailSection title="Run History">
          <p>Run 1</p>
        </DetailSection>
      </DetailPanel>,
    );
    expect(text(html)).toContain("Web › Build Login page running");
    expect(text(html)).toContain("Stop");
    expect(html).toMatch(/<section[^>]*aria-label="Run History"[^>]*>.*<h3[^>]*>Run History<\/h3>.*Run 1/);
  });
});
