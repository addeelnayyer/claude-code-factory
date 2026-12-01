# Flow smoke tests

Each user flow through the Inbox, the Board and their setup screens is a test here, run in a headless Chromium against the real app wired to the fakes in `tests/support/` (ADR 0010).

```sh
bun run flows:install                          # once per machine: Playwright's Chromium (test:flows does it if missing)
bun run test:flows                             # build dist/web, run every tests/flows/**/*.flow.ts
bun run test:flows tests/flows/board.flow.ts   # one file; bun test options pass through, e.g. -t "Backlog"
FLOWS_NO_BUILD=1 bun run test:flows ...        # reuse the last build of dist/web
```

Files are named `*.flow.ts` so `bun test` leaves them out. Runs on separate checkouts don't share anything: each flow listens on its own free port with an in-memory database. Two runs in the same checkout would rebuild `dist/web` under each other, so use `FLOWS_NO_BUILD=1` for the second.

## Writing one

```ts
import { describe, test } from "bun:test";
import { expect, useFlows } from "./support/flow.ts";

const flows = useFlows(); // once per file: tears each flow down after its test

describe("Board", () => {
  test("a Work Item in the Tracker shows in the Backlog", async () => {
    const flow = await flows.start(); // fresh database, fresh fakes, fresh browser context
    flow.ado.add({ id: 101, title: "Login page", type: "User Story", state: "Active", project: "Web" });
    await flow.configure(["Web"]);
    await flow.post("/api/backlog/refresh");

    await flow.open("#/inbox");
    await flow.page.getByRole("navigation").getByRole("link", { name: "Board" }).click();

    await expect(flow.page.getByRole("region", { name: "Backlog" }).getByText("Login page")).toBeVisible();
  });
});
```

`flow` is everything `createHarness` returns (`tests/support/harness.ts`: the fakes, `configure`, `get`/`post`/`put`/`patch`/`del`, `addBuckets`, `lineUp`, `settledRun`, `arrivesIn`, …) plus:

| | |
|---|---|
| `page`, `context` | The Playwright page and its browser context. |
| `open(route)` | Loads the app at a hash route (`"#/backlog"`, `"#/work-item/101"`) and waits for its service worker. Use it rather than `page.goto`. |
| `reload()` | Reloads the page itself (not just its hash route), waiting for the service worker as `open` does. Use it rather than `page.reload`, e.g. to see what survives a reload. |
| `choose(combobox, option)` | Opens the combobox named `combobox` and clicks the option whose whole name is `option`. |
| `answerConfirm({ accept })` | Answers the next Confirm, the app's `alertdialog`: presses its action, or Cancel when `accept: false`. Call it before the click; once the Confirm has closed it resolves with the message, its question then its detail. It answers a native `confirm` the same way, though the app raises none; unanswered native dialogs are dismissed. |
| `holdNext(path)` | Holds the next request to the app whose path matches the regex until you call the function it returns, so you see the page while the request is in flight; that function fails if nothing was held. The server holds it: use it rather than `page.route`, which misses requests once the service worker is involved. |
| `notifications("granted" \| "denied")` | What the browser says about notification permission. Call before `open`. |
| `expect` | Playwright's assertions; each retries for up to 5s, so a live update over SSE needs no sleep. Use `bun:test`'s `expect` for plain values. |
| `eventually(check, message?)` | Waits until a condition on the fakes or the API holds, for things the page doesn't show. |
| `repoBinding(project, repo)` | Binds an ADO repo to a fresh real git clone; answers the Repo Binding's id. Needed before any Pipeline. The clone's origin works offline (below). |
| `scratch()` | The flow's temp folder of git clones (`clone`, `bare`, `git`, `commit`), for GitHub bindings or dirty worktrees. |
| `origin`, `end()` | Where the app is served; ending the flow early (it ends after the test anyway). |

Use the API (`flow.post(...)`) to set up what the flow under test doesn't cover, and the browser for the steps it does.

Set-up shared by several flows lives in `tests/flows/support/`, beside `flow.ts`:

- `push.ts`: `standInPushService(flow)`, since headless Chromium has no push service; call it before `open`.

## Finding things: role and accessible name only

Find elements by role and accessible name (`getByRole("button", { name: "Line Up" })`), or by label (`getByLabel`), or by visible text (`getByText`). Never by CSS class, test id, element id or DOM structure: the redesign replaces every component, and the class names and nesting go with them. Narrow a search by scoping it to a landmark or a named container (`getByRole("navigation")`, `getByRole("region", { name: "Backlog" })`, `getByRole("dialog", { name: ... })`, `getByRole("tabpanel", { name: ... })`), not by position.

A control or region with no accessible name is a bug in the app. Report it rather than reaching for a selector. If your flow can't go on without it, give it a name in `src/web` (`aria-label`, or a `<label>`) as the one change to app code a flow test may make, and say so in your pull request. Nothing else in `src/web` or the server changes for a flow test.

`await page.getByRole("main").ariaSnapshot()` (or the `ariaSnapshot` in a failed assertion's output) shows the roles and names Playwright sees.

## Scripting the fakes

All are in `tests/support/`; their doc comments say more.

- **ADO** (`flow.ado`, `fake-ado.ts`): `add(...workItems)` and `update(id, patch)`; `addRepo`, `setStates`, `forbidTransition`; failures with `failWith(message, kind?)` (every call), `failStateWriteWith`, `failCommentWith`, …, each undone with `null`; `holdListings()` holds every listing until the function it returns is called. Assigned to `me@example.com` unless `assignedTo` says otherwise. New Work Items reach the board on a Backlog refresh (`flow.post("/api/backlog/refresh")`) or a poll.
- **GitHub** (`flow.github`, `fake-github.ts`): `add(...issues)`, `update(repo, number, patch)`, `failWith`, `failStateWriteWith`, `failCommentWith`, `disableSubIssues`, `disableDependencies`. The user is `octocat`.
- **Claude Runner** (`flow.claude`, `fake-claude.ts`): every Run succeeds at once unless you call `hold()` first; then `await claude.nextRun()` takes the next Run, and the Run is yours to drive: `say(id, text)`, `call(id, name, input)` / `returned(id, content)`, `ask(tool, input)` (an approval request; resolves with the decision), `reply()`, `succeed()`, `exit(error?)`, `reportUsageLimit(info)`, `nextMessage()` for Nudges and answers it heard.
- **Allowlist Proposer** (`flow.proposer`): proposes `patterns` at once, or `hold()` then `nextProposal()` and `answer(patterns)` / `fail(message)`.
- **Model Source** (`flow.models`): `models` to list, `failure` to fail with. Pass your own to `flows.start({ models })` to script it before the board first asks.
- **Sign-in check** (`flow.signIn`): set `outcome` (`{ condition: "signed-out", error }`, `"refused"`, or back to `"connected"`); the app sees it at its next check, or at once after `flow.post("/api/claude-connection/check")` (what Check again does).
- **Push Sender** (`flow.push`): records Sticky Notifications instead of sending them; `nextPushes()` waits for some. `gone.add(endpoint)` makes a subscription dead.
- **Chime Player** (`flow.chime`): counts `plays`; `flows.start({ chimeUnavailable: true })` for a machine with no sound.
- `flows.start({ instanceName, minuteMs })`: name the Instance; shorten a minute so polling and Chimes happen within a test.

## Guarantees and pitfalls

- Git never reaches a real host either. Every clone from `repoBinding` or `scratch().clone(name, origin)` keeps `origin` set to the URL given (so the Repo Binding is the right ADO or GitHub repo to the app), but its config sends fetches and pushes to a local bare repo (`url.<bare>.insteadOf`) that already has `main`. So Clean Up's losses preview fetches at once, and a test can push to origin; don't redirect origin yourself. `git remote get-url` shows the bare repo; `git config remote.origin.url` shows the URL as given.
- A request from the browser to any host but the app is refused, and fails the test when it ends. So does an uncaught error in the page. External links (ADO, GitHub) are fine to look at but not to follow.
- One Chromium serves the whole run, each flow in a fresh context of its own, and it's never closed until the process exits. Don't launch or close a browser in a test: under Bun, a closed browser's pipe handles close their fd numbers again when garbage-collected, which breaks whichever browser reuses those numbers next (Playwright then hangs, and DEBUG=pw:browser shows "Connection terminated while reading from pipe").
- Each `flows.start()` is independent; you can start two in one test, e.g. to compare.
- Don't end a test while the page is mid-request on purpose (navigating away then returning at once, say): closing a context with a request in flight can break Playwright's connection for the rest of the file. `open` and teardown already wait for the service worker and leave the page first.
- Text often appears twice (a card's latest Transcript line and the drawer's Transcript, say). Scope by a named container; Playwright fails on more than one match.
- Bun's per-test timeout is 30s under `test:flows`; Playwright's actions and assertions give up after 5s, so a failure names the step.
