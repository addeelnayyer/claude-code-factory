// Flows: Inbox and Board, flow 12, Follow a Sticky Notification: notifications are
// turned on in Settings, one arrives when a Run needs the user, following it opens the Work Item's drawer on the Board,
// and dealing with the Run closes the notification while the app is open.
//
// Headless Chromium has no push service, so two things stand in for it: the page's PushManager answers with a made-up
// subscription (nothing leaves the machine), and what the fake Push Sender recorded is delivered to the app's service
// worker through Chromium's DevTools protocol, where sw.js shows it as it would a real push. A real OS notification
// click can't be driven, so the test follows the notification's target hash instead.
import { expect as expectValue, describe, test } from "bun:test";
import { expect, useFlows, type Flow } from "./support/flow.ts";
import { STAND_IN_ENDPOINT as ENDPOINT, standInPushService } from "./support/push.ts";

const flows = useFlows();

/** Delivers a pushed message to the app's service worker, which shows it as a notification. */
async function deliver(flow: Flow, message: unknown) {
  const cdp = await flow.context.newCDPSession(flow.page);
  const registered = new Promise<string>(resolve =>
    cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const live = registrations.find(r => !r.isDeleted);
      if (live) resolve(live.registrationId);
    }),
  );
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: flow.origin, registrationId: await registered, data: JSON.stringify(message) });
  await cdp.detach();
}

/** The tags of the app's notifications on screen. */
const shownTags = (flow: Flow) =>
  flow.page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(n => n.tag));

describe("Follow a Sticky Notification", () => {
  test("turned on in Settings, a notification for a Run awaiting approval opens its Work Item, and closes once it's approved", async () => {
    const flow = await flows.start();
    flow.ado.add({ id: 1, title: "Login page", type: "User Story", state: "Active", project: "Web" });
    await flow.configure(["Web"]);
    await flow.post("/api/backlog/refresh");
    const repoBindingId = await flow.repoBinding("Web", "web-app");
    const { id: pipelineId } = (await flow.post("/api/pipelines", { name: "Features", repoBindingId })).body;
    const [analyze] = await flow.addBuckets(pipelineId, ["Analyze", "=Closed"]);
    flow.claude.hold();
    await standInPushService(flow);

    // 1. Enable notifications in Settings. The browser hasn't been asked yet, then allows them when asked.
    await flow.open("#/settings");
    const notifications = flow.page.getByRole("main");
    await expect(notifications.getByText("Off.", { exact: true })).toBeVisible();
    await flow.notifications("granted");
    await notifications.getByRole("button", { name: "Turn on notifications" }).click();
    await expect(notifications.getByText(/^On\. Runs that finish, fail or await approval notify you/)).toBeVisible();
    await expect(notifications.getByRole("button", { name: "Turn on notifications" })).toHaveCount(0);

    // 2. A Run needs the user: the server pushes to the subscription Settings registered.
    await flow.put(`/api/work-items/1/placement`, { bucketId: analyze });
    const run = await flow.claude.nextRun();
    const decision = run.ask("Bash", { command: "npm test" });
    await flow.eventually(() => flow.push.sent.length > 0, "a Sticky Notification being pushed");
    const [{ endpoint, message }] = flow.push.sent.splice(0) as [(typeof flow.push.sent)[number]];
    expectValue(endpoint).toBe(ENDPOINT);
    expectValue(message.title).toContain("#1 Login page");
    expectValue(message.options.data).toEqual({ url: "/#/work-item/1" });
    // Under load, Chromium sometimes drops a push delivered this way, so it's delivered again until shown; one with the
    // same tag replaces the last.
    await expect
      .poll(async () => {
        const shown = await shownTags(flow);
        if (!shown.length) await deliver(flow, message);
        return shown;
      })
      .toEqual([message.options.tag]);

    // Clicking it opens the app at its target: the Board with the Work Item's drawer open, the address back on the Board.
    const target = new URL(message.options.data.url, flow.origin).hash;
    expectValue(target).toBe("#/work-item/1");
    await flow.open(target);
    const drawer = flow.page.getByRole("dialog", { name: "Login page" });
    await expect(drawer).toBeVisible();
    await expect(flow.page).toHaveURL(/#\/backlog$/);

    // 3. Dealing with it closes the notification while the app is open.
    await drawer.getByRole("button", { name: "Allow", exact: true }).click();
    expectValue((await decision).behavior).toBe("allow");
    await expect.poll(() => shownTags(flow)).toEqual([]);
    run.succeed();

    // The drawer was opened over the Board.
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(flow.page.getByRole("region", { name: "Backlog" })).toBeVisible();
  });
});
