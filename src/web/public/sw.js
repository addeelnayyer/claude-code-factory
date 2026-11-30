// Service worker: makes the app installable, keeps the shell available offline, and shows Sticky Notifications.
// API calls always go to the network; the board's data lives on the local server.
const CACHE = "cco-shell-v1";

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(["/", "/manifest.webmanifest", "/icon-192.png"])));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // Network first, so a rebuilt app shows up immediately; the cache is only a fallback.
  event.respondWith(
    fetch(event.request)
      .then(res => {
        const copy = res.clone();
        if (res.ok) caches.open(CACHE).then(cache => cache.put(event.request, copy));
        return res;
      })
      .catch(() => caches.match(event.request).then(hit => hit ?? caches.match("/"))),
  );
});

// Sticky Notifications: the server pushes one to show, tagged by Work Item. The open app closes them (see push.ts).
self.addEventListener("push", event => {
  const message = event.data?.json();
  if (!message) return;
  // renotify: a newer notification for the same Work Item alerts again instead of replacing the old one silently.
  event.waitUntil(self.registration.showNotification(message.title, { ...message.options, renotify: true, icon: "/icon-192.png" }));
});

// Clicking one opens the app on its Work Item, in the window already open if there is one.
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? "/", location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(windows => {
      const open = windows.find(w => new URL(w.url).origin === location.origin);
      if (!open) return self.clients.openWindow(url);
      open.postMessage({ type: "open", url });
      return open.focus();
    }),
  );
});
