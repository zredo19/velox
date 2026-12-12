// Minimal Velox Mobile service worker for HTTPS PWA installability and notification clicks.
// Intentionally does NOT cache dynamic API or WebSocket traffic, and is only registered over HTTPS.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Network-only pass-through keeps Chromium PWA install criteria satisfied without stale bundles.
  if (event.request.method !== "GET") return;
  event.respondWith(fetch(event.request));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(self.registration.scope || "./");
    }),
  );
});
