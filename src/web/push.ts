// Sticky Notifications in the browser: asking permission, keeping this browser's Web Push subscription on the server, and
// closing a notification once its Work Item is dealt with.
import { api, onServerEvent } from "./api.ts";

/** Whether this browser gets Sticky Notifications: "default" means it hasn't been asked yet. */
export type PushState = NotificationPermission | "unsupported";

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export const pushState = (): PushState => (supported() ? Notification.permission : "unsupported");

/** Asks permission (call from a click: browsers ignore it otherwise) and, once granted, subscribes. */
export async function enablePush(): Promise<PushState> {
  if (!supported()) return "unsupported";
  const permission = await Notification.requestPermission();
  if (permission === "granted") await subscribe();
  return permission;
}

/** Sends the subscription again on each start, in case the server lost it or the browser renewed it. */
export async function resubscribe() {
  if (pushState() === "granted") await subscribe();
}

async function subscribe() {
  const registration = await navigator.serviceWorker.ready;
  const key = base64UrlBytes((await api.pushKey()).publicKey);
  let subscription = await registration.pushManager.getSubscription();
  // One made with another key (say, after the data folder was reset) can't receive this server's pushes.
  if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = subscription.toJSON();
  await api.subscribePush({ endpoint: endpoint!, keys: { p256dh: keys!.p256dh!, auth: keys!.auth! } });
}

function base64UrlBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function sameBytes(a: ArrayBuffer | null, b: Uint8Array) {
  if (!a || a.byteLength !== b.length) return false;
  const bytes = new Uint8Array(a);
  return bytes.every((byte, i) => byte === b[i]);
}

/**
 * Closes a Work Item's notification when the server says it was dealt with. The server can't close it with a push, since
 * every push must show a notification, so this needs the app open; until then the notification stays on screen.
 */
export function closeClearedNotifications() {
  if (!supported()) return;
  onServerEvent("notification.cleared", ({ tag }) => {
    void navigator.serviceWorker.ready.then(r => r.getNotifications({ tag })).then(shown => shown.forEach(n => n.close()));
  });
}

/** Follows the service worker when a notification is clicked while the app is already open. */
export function followNotificationClicks() {
  if (!supported()) return;
  navigator.serviceWorker.addEventListener("message", e => {
    if (e.data?.type === "open") location.hash = new URL(e.data.url, location.origin).hash;
  });
}
