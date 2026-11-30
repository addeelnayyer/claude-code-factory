// Headless Chromium has no push service, so flows that turn notifications on stand one in: the page's PushManager
// answers with a made-up subscription, and nothing leaves the machine.
import type { Flow } from "./flow.ts";

/** The endpoint the stand-in push service hands the page. */
export const STAND_IN_ENDPOINT = "https://push.invalid/subscription/1";

/** Makes the page's PushManager subscribe without a push service, answering a subscription to STAND_IN_ENDPOINT. */
export function standInPushService(flow: Flow) {
  return flow.context.addInitScript(endpoint => {
    let subscription: PushSubscription | null = null;
    PushManager.prototype.getSubscription = () => Promise.resolve(subscription);
    PushManager.prototype.subscribe = function (options?: PushSubscriptionOptionsInit) {
      const json = { endpoint, keys: { p256dh: "BStandInP256dh", auth: "StandInAuth" } };
      subscription = {
        endpoint,
        expirationTime: null,
        options: { userVisibleOnly: true, applicationServerKey: (options?.applicationServerKey as ArrayBuffer | null) ?? null },
        getKey: () => null,
        toJSON: () => json,
        unsubscribe: () => Promise.resolve((subscription = null) === null),
      } as unknown as PushSubscription;
      return Promise.resolve(subscription);
    };
  }, STAND_IN_ENDPOINT);
}
