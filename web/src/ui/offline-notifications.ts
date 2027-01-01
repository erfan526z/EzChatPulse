import { api, ApiError, type Digest, type NotificationSettings } from '../api';
import { isDesktop } from '../client';
import { disablePush, enablePush, pushEnabled } from '../push';
import { ensureNotifications, notifyPermission, notifyPrefs } from './notifications';
import { toast } from './toast';

interface Controls {
  card: (...children: HTMLElement[]) => HTMLDivElement;
  row: (label: string, sub: string, control: HTMLElement) => HTMLDivElement;
  toggle: (initial: boolean, change: (on: boolean) => void) => HTMLButtonElement;
}

export function offlineNotifications(userId: number, { card, row, toggle }: Controls) {
  let settings: NotificationSettings | undefined;
  let registration: ServiceWorkerRegistration | null = null;
  let subscribed = false;
  let pushBusy = false;
  let mailBusy = false;

  const push = toggle(false, next => void setPush(next));
  push.setAttribute('aria-label', 'Background push');
  push.id = 'set-push';
  const pushRow = row('Background push', 'Loading…', push);
  const choices = document.createElement('div');
  choices.className = 'set-chips';
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', 'Email digest');
  const buttons = (['off', 'hourly', 'daily'] as const).map(value => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'set-chip';
    chip.dataset.digest = value;
    chip.textContent = value[0]!.toUpperCase() + value.slice(1);
    chip.onclick = () => void setDigest(value);
    choices.append(chip);
    return chip;
  });
  const mailRow = row('Email digest', 'Loading…', choices);
  mailRow.classList.add('stack');
  // Desktop clients receive live notifications from the tray. Their system
  // engines cannot register a background Web Push subscription.
  const root = isDesktop ? card(mailRow) : card(pushRow, mailRow);
  root.id = 'set-offline-notifications';
  root.hidden = true;

  function paint(): void {
    if (!settings) return;
    const live = notifyPrefs().enabled && notifyPermission() === 'granted';
    const supported = Boolean(registration?.pushManager && 'caches' in window);
    if (!live) subscribed = false;
    push.classList.toggle('on', subscribed);
    push.setAttribute('aria-checked', String(subscribed));
    push.disabled = pushBusy || !live || !settings.pushPublicKey || !supported;
    pushRow.querySelector('.sub')!.textContent =
      !settings.pushPublicKey ? 'Push is unavailable on this server.' :
      !supported ? 'Use a browser or installed web app with push support.' :
      !live ? 'Turn on notifications above first.' :
      'Show counts when none of your devices are connected.';

    mailRow.querySelector('.sub')!.textContent =
      !settings.mailAvailable ? 'Email delivery is unavailable on this server.' :
      !settings.emailVerified ? 'Verify your email address in Account first.' :
      'A count of unread messages missed while offline. No message text or names.';
    for (const chip of buttons) {
      const on = chip.dataset.digest === settings.digest;
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', String(on));
      chip.disabled = mailBusy || (chip.dataset.digest !== 'off' && (!settings.emailVerified || !settings.mailAvailable));
    }
  }

  async function setPush(next: boolean): Promise<void> {
    if (!registration || !settings?.pushPublicKey || pushBusy) return;
    pushBusy = true;
    push.disabled = true;
    try {
      if (next) {
        await enablePush(registration, settings.pushPublicKey, userId, notifyPrefs().sound !== 'os');
        if (!notifyPrefs().enabled) return await disablePush();
      } else await disablePush();
      subscribed = next;
    } catch (error) {
      subscribed = false;
      toast(error instanceof ApiError ? error.message : 'Could not update background push on this device.', 'error');
    } finally { pushBusy = false; paint(); }
  }

  async function setDigest(value: Digest): Promise<void> {
    if (!settings || mailBusy || settings.digest === value) return;
    mailBusy = true;
    paint();
    try { settings = await api.digest(value); }
    catch (error) { toast(error instanceof ApiError ? error.message : 'Could not save your email digest.', 'error'); }
    finally { mailBusy = false; paint(); }
  }

  // An older server may only offer live notifications. Never require this
  // endpoint for login, opening the settings screen or changing local prefs.
  void (async () => {
    try {
      [settings, registration] = await Promise.all([api.notifications(), ensureNotifications()]);
      subscribed = await pushEnabled(userId, settings.pushPublicKey);
      root.hidden = false;
      paint();
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) toast('Offline settings are unavailable.', 'error');
    }
  })();
  return { root, paint };
}
