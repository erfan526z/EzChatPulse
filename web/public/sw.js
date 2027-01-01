/* Live tabs use registration.showNotification(). Offline deliveries get a
 * count-only encrypted push. Both paths use the same chat tags and click handler. */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

// A provider can release several pending events at once when a phone gets
// back online. Serialize the read/replace pair so two counts cannot overwrite
// each other. One failed notification must not block later deliveries.
let displaying = Promise.resolve();
function showPush(payload) {
  const result = displaying.then(() => displayPush(payload));
  displaying = result.catch(() => {});
  return result;
}

async function displayPush(payload) {
  let notice;
  try { notice = payload?.json(); } catch { return; }
  if (!positiveInt(notice?.chatId) || !positiveInt(notice.count) || !notice.device) return;
  const tag = `chat-${notice.chatId}`;
  const prior = await self.registration.getNotifications?.({ tag }).catch(() => []);
  const consent = await caches.match('/.chatpulse-push', { cacheName: 'chatpulse-push-v1' });
  if (!consent) return;
  const binding = await consent.json();
  if (binding.device !== notice.device) return;
  const old = prior?.[0]?.data?.count;
  const count = notice.count + (positiveInt(old) ? old : 0);
  await self.registration.showNotification('EzChatPulse', {
    body: `${count} new message${count === 1 ? '' : 's'}`,
    tag, renotify: true, silent: binding.silent !== false,
    icon: '/notify-icon.png', badge: '/notify-badge.png',
    data: { chatId: notice.chatId, count },
  });
}

self.addEventListener('push', event => event.waitUntil(showPush(event.data)));

self.addEventListener('notificationclick', (event) => {
  const data = (event.notification && event.notification.data) || {};
  const chatId = positiveInt(data.chatId) ? data.chatId : null;
  event.notification.close();

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

      // prefer a tab that is already on the app: focus it and tell it which chat
      for (const client of all) {
        const url = new URL(client.url);
        if (url.origin !== self.location.origin || url.pathname !== '/' || !('focus' in client)) continue;
        try { await client.focus(); } catch { continue; }
        client.postMessage({ t: 'notif.open', chatId });
        return;
      }

      // otherwise open one, remembering the chat in the query string
      const url = chatId ? `/?open=${chatId}` : '/';
      await self.clients.openWindow(url);
    })(),
  );
});

/* A pass-through fetch handler. No responses are cached: the app is network-first by
 * design (a stale shell would be worse than a reload). Chrome's install
 * criteria want a fetch handler to exist, and this is the honest one —
 * the browser handles every request exactly as it would without a worker. */
self.addEventListener('fetch', () => {});
