# Flow smoke tests drive Playwright from `bun test`, in the app's process

ADR 0009 gives every screen a smoke test of its flows before it is redesigned. Those tests need a real browser against the real app, and they need to script the fakes in `tests/support/` while they run: add Work Items and pull requests, hold a Run and say what Claude says, fail a Tracker or the sign-in check. The fakes are in-process objects, some built on Bun APIs, so the app has to run under Bun and the test has to hold the same instances. We use Playwright's library (`@playwright/test` for its `chromium` and its retrying `expect`, not its test runner) from `bun test`, in the same process as `createHarness`. Each test gets a fresh harness served on a free 127.0.0.1 port with the built PWA, and a fresh browser context. There is no control channel: the test calls the fakes directly.

## Considered Options

- **A test-only entry point running the app as its own Bun process, with a control channel for the fakes**: rejected. Every fake method a flow wants would need a message over the channel and a handler behind it, and a Run held by the test (`claude.nextRun()`, `run.say(...)`) would have to be proxied call by call. In one process the flow uses the fakes exactly as the unit tests do.
- **Playwright's own test runner**: rejected. It runs under Node, so it can't import the Bun-based fakes, and it would force the separate-process shape above.
- **Puppeteer**: rejected. It is Chromium-only like our setup but has no role-and-name locators with auto-waiting, which every flow test leans on, and no retrying assertions.
- **A DOM emulation (happy-dom, jsdom) instead of a browser**: rejected. No real layout, service worker, `EventSource` or notification permission, and the redesign must pass in the browser it runs in.

## Consequences

- `bun run test:flows` installs Chromium if missing, builds `dist/web` and runs `tests/flows/**/*.flow.ts`. The `.flow.ts` name keeps them out of `bun test`, which finds only `*.test.ts` files.
- We run full Chromium in its new headless mode (`channel: "chromium"`), not the headless shell, because the shell answers `denied` to `Notification.permission` whatever is granted.
- Playwright is not officially supported under Bun. It works here, with one known sharp edge: ending a context while the browser still has a request in flight (the service worker caching the shell, say) can break the browser connection for the rest of the file. The harness waits for the service worker on every `open` and leaves the page before closing it.
- Flow tests find elements by role and accessible name only (`tests/flows/README.md`), so the same test passes before and after a screen is redesigned. A control with no accessible name is reported as a bug in the app (and fixed there by giving it a name, if the flow needs it), never worked around with a selector.
