/* Service worker: everything notification-related that has to outlive a render.
 *
 * Deliberately small. The page decides WHEN to notify (it has the socket, the
 * active chat and the settings); the worker only has to survive the click.
 *
 * Why a worker at all, when no push is involved: Chrome on Android refuses
 * `new Notification()` from a page and only accepts
 * `registration.showNotification()`. Routing both platforms through the worker
 * keeps one code path.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('notificationclick', (event) => {
  const data = (event.notification && event.notification.data) || {};
  event.notification.close();

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

      // prefer a tab that is already on the app: focus it and tell it which chat
      for (const client of all) {
        if (!('focus' in client)) continue;
        await client.focus();
        client.postMessage({ t: 'notif.open', chatId: data.chatId ?? null });
        return;
      }

      // otherwise open one, remembering the chat in the query string
      const url = data.chatId != null ? `/?open=${encodeURIComponent(data.chatId)}` : '/';
      await self.clients.openWindow(url);
    })(),
  );
});

/* A pass-through fetch handler. Nothing is cached: the app is network-first by
 * design (a stale shell would be worse than a reload). Chrome's install
 * criteria want a fetch handler to exist, and this is the honest one —
 * the browser handles every request exactly as it would without a worker. */
self.addEventListener('fetch', () => {});
