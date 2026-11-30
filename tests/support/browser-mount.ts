// Mounts a component in a real Chromium for a component test that needs keys and focus, which static markup can't
// drive. `entry` is a .tsx file that renders the component into #root; it is bundled with Bun and served from a page
// with no server behind it, so any API call the component makes fails as a network error would.
import { chromium, type Browser, type Page } from "@playwright/test";

const ORIGIN = "http://component.test";

export async function mount(entry: string): Promise<{ page: Page; close: () => Promise<void> }> {
  // Bundled by a separate `bun build`: Bun.build run inside `bun test` can't resolve the app's relative imports.
  const built = Bun.spawnSync(["bun", "build", entry, "--target", "browser", "--define", 'process.env.NODE_ENV="development"']);
  if (!built.success) throw new Error(`Couldn't bundle ${entry}:\n${built.stderr.toString()}`);
  const script = built.stdout.toString();
  const browser: Browser = await chromium.launch({ channel: "chromium" });
  const page = await browser.newPage();
  await page.route(`${ORIGIN}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: '<div id="root"></div><script src="/entry.js"></script>' });
    if (path === "/entry.js") return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "No server in a component test." }) });
  });
  await page.goto(`${ORIGIN}/`);
  return { page, close: () => browser.close() };
}
