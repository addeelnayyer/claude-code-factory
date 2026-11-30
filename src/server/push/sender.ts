// The Push Sender delivers Web Push messages to the browser's service worker. Tests swap it for one that records them.

/** A browser's Web Push subscription, as `PushSubscription.toJSON()` gives it. */
export type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

/**
 * A notification for the service worker to show. Every push shows one: browsers revoke or flag subscriptions that receive
 * pushes showing nothing, so the open app closes notifications instead (see the `notification.cleared` event).
 */
export type PushMessage = {
  title: string;
  /** Passed to `showNotification` as they are. */
  options: { tag: string; body: string; requireInteraction: true; data: { url: string } };
};

export interface PushSender {
  /** The VAPID public key that browsers subscribe with. */
  readonly publicKey: string;
  /** Delivers the message; resolves to "gone" when the push service says the subscription no longer exists. */
  send(subscription: PushSubscription, message: PushMessage): Promise<"sent" | "gone">;
}
