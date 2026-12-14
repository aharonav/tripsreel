// Minimal service worker — exists so notifications work on Android.
//
// Chrome on Android does NOT support `new Notification(...)` from a page (it throws), only
// `ServiceWorkerRegistration.showNotification(...)`. This worker does no caching and no fetch
// interception; it's registered solely so the "your reel is ready" ping can fire on Android.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Tapping the notification focuses the reel tab (or reopens it if the tab was discarded).
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((tabs) => {
      for (const t of tabs) {
        if (t.url.includes("/create")) return t.focus();
      }
      return self.clients.openWindow(url);
    }),
  );
});
