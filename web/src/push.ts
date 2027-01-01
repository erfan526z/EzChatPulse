import { api, getToken, setToken } from './api';

// This small per-device opt-in is the only persistent state shared with sw.js.
// The worker never needs an account token, a push endpoint or a cached chat.
const CACHE = 'chatpulse-push-v1';
const BINDING = '/.chatpulse-push';
interface Binding {
  userId: number;
  device: string;
  appKey: string;
  silent: boolean;
}

async function binding(cache?: Cache): Promise<Binding | null> {
  if (!('caches' in window)) return null;
  const response = cache ? await cache.match(BINDING) : await caches.match(BINDING, { cacheName: CACHE });
  return response ? await response.json() as Binding : null;
}

// Write only to the cache opened at the start of the operation. If another
// tab has deleted it in the meantime, this handle cannot resurrect consent.
async function saveBinding(cache: Cache, state: Binding): Promise<void> {
  await cache.put(BINDING, new Response(JSON.stringify(state)));
}

export async function pushEnabled(userId: number, appKey: string | null): Promise<boolean> {
  const state = await binding().catch(() => null);
  return state?.userId === userId && state.appKey === appKey;
}

export async function updatePushSound(silent: boolean): Promise<void> {
  if (!('caches' in window) || !await caches.has(CACHE)) return;
  const cache = await caches.open(CACHE);
  const state = await binding(cache);
  if (state && state.silent !== silent) await saveBinding(cache, { ...state, silent });
}

async function removeSubscription(sub: PushSubscription): Promise<void> {
  const [local, remote] = await Promise.allSettled([sub.unsubscribe(), api.unsubscribePush(sub.endpoint)]);
  if ((local.status === 'rejected' || !local.value) && remote.status === 'rejected') {
    throw new Error('Could not unregister this device');
  }
}

export async function disablePush(): Promise<void> {
  // Clear consent first. A late delivery must not show on a signed-out device.
  if ('caches' in window) await caches.delete(CACHE).catch(() => false);
  const reg = await navigator.serviceWorker?.getRegistration();
  if (!reg) return;
  const notifications = await reg.getNotifications?.().catch(() => []);
  for (const n of notifications ?? []) n.close();
  const sub = await reg.pushManager?.getSubscription();
  if (sub) await removeSubscription(sub);
}

export async function logout(): Promise<void> {
  // Network failures must never trap someone in a session on a shared device.
  await Promise.race([disablePush().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1500))]);
  setToken(null);
  location.reload();
}

/** Call from an explicit gesture with the permission already granted. */
export async function enablePush(
  reg: ServiceWorkerRegistration, appKey: string, userId: number, silent: boolean,
): Promise<void> {
  const token = getToken();
  const cache = await caches.open(CACHE);
  const existing = await reg.pushManager.getSubscription();
  if (existing) await removeSubscription(existing);
  const bytes = Uint8Array.from(atob(appKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
  try {
    const device = sub.toJSON().keys?.p256dh;
    if (!device || !token || getToken() !== token) throw new Error('Session changed');
    await api.subscribePush(sub);
    if (getToken() !== token) throw new Error('Session changed');
    await saveBinding(cache, { userId, device, appKey, silent });
    if ((await binding())?.device !== device) throw new Error('Registration cancelled');
  } catch (error) {
    await removeSubscription(sub).catch(() => {});
    throw error;
  }
}

/** Reuse an opted-in subscription only for its original account and signing key.
 * A changed provider or a lost subscription requires a new gesture. */
export async function syncPush(userId: number, enabled: boolean): Promise<void> {
  const token = getToken();
  const state = await binding();
  if (!state || !token || getToken() !== token) return;
  if (!enabled || state.userId !== userId) return disablePush();
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = await reg?.pushManager?.getSubscription();
  if (getToken() !== token) return;
  if (!sub || sub.toJSON().keys?.p256dh !== state.device) return disablePush();
  const settings = await api.notifications();
  // A slow settings request must not re-enroll a device after the user
  // switches accounts, signs out, or turns off background push.
  if ((await binding())?.device !== state.device || getToken() !== token) return;
  if (settings.pushPublicKey !== state.appKey) return disablePush();
  await api.subscribePush(sub);
}
