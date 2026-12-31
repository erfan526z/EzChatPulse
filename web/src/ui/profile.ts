import { api } from '../api';
import { setIcon } from './icons';
import { store } from '../store';
import { openChat } from '../actions';
import { avatarEl, formatLastSeen } from './format';
import { toast } from './toast';
import { pushBackLayer } from './back-stack';
import { actionRow } from './action-row';
import { chatRadioRow } from './player';

/**
 * A person's profile — the same screen shape as group info (chat-info.ts).
 *
 * Parity rule (2026-12-17): the app has two layouts, not four screens. On wide
 * (two-column) the right column shows the group or user info in place of the
 * conversation; on a phone the same content is a full screen. Both screens are
 * `.settings-screen` mounted inside #chat-pane: fixed on phones (covering the
 * viewport), absolute on wide (covering only the right column).
 *
 * Server-side rule: you can only open the profile of someone you already share a
 * chat with (or anyone, if you are an admin) — so ids cannot be walked to harvest
 * names. A 403 is shown as a short explanation rather than silently failing.
 */

let closeCurrent: (() => void) | null = null;
let dropLayer: (() => void) | null = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export async function openProfile(userId: number, chatId?: number): Promise<void> {
  closeCurrent?.();

  let data;
  try {
    data = await api.profile(userId);
  } catch (err) {
    const status = (err as { status?: number }).status;
    toast(
      status === 403 ? 'You can only view profiles of people you share a chat with' : 'Could not load that profile',
      'error',
    );
    return;
  }

  const { user, commonGroups } = data;
  const isMe = store.state.session?.user.id === user.id;

  const screen = el('div', 'settings-screen chat-info profile-screen');
  screen.setAttribute('role', 'dialog');
  screen.setAttribute('aria-label', 'Profile');

  const top = el('header', 'screen-top');
  const back = el('button', 'icon-btn');
  back.type = 'button';
  back.title = 'Back';
  back.setAttribute('aria-label', 'Back');
  setIcon(back, 'back');
  top.append(back, el('h1', 'screen-title', 'Profile'));

  const scroll = el('div', 'set-scroll');
  screen.append(top, scroll);

  const host = document.getElementById('chat-pane') ?? document.body;
  host.appendChild(screen);

  dropLayer = pushBackLayer(() => close());

  const close = (): void => {
    const drop = dropLayer;
    dropLayer = null;
    drop?.();
    document.removeEventListener('keydown', onKey);
    screen.classList.remove('show');
    window.setTimeout(() => screen.remove(), 200);
    closeCurrent = null;
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  back.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  closeCurrent = close;
  requestAnimationFrame(() => screen.classList.add('show'));

  // ── head: same block as group info — big avatar, name, presence ─────────
  const head = el('div', 'ci-head');
  const avatar = avatarEl(user.id, user.displayName, 96, user.avatarUrl);
  avatar.classList.add('ci-avatar');
  head.append(avatar, el('div', 'ci-name', user.displayName));
  head.append(
    el(
      'div',
      'ci-sub',
      `@${user.username} · ${user.online ? 'online' : formatLastSeen(user.lastSeenAt)}`,
    ),
  );
  scroll.appendChild(head);

  if (!isMe) {
    scroll.appendChild(
      actionRow([
        {
          icon: 'send',
          label: 'Message',
          onClick: () => {
            void (async () => {
              try {
                const { chatId } = await api.createPrivate(user.id);
                close();
                await openChat(chatId);
              } catch {
                toast('Could not open that chat', 'error');
              }
            })();
          },
        },
      ]),
    );
  }

  if (chatId) scroll.append(chatRadioRow(chatId, close));

  // ── fields: value above its label ───────────────────────────────────────
  const fieldGroup = (value: string, label: string): HTMLDivElement => {
    const group = el('div', 'profile-field');
    group.append(el('div', 'profile-field-value', value), el('div', 'profile-field-label', label));
    return group;
  };

  const fields = el('div', 'profile-fields');
  if (user.bio) fields.appendChild(fieldGroup(user.bio, 'Bio'));
  fields.appendChild(fieldGroup(`@${user.username}`, 'Username'));
  fields.appendChild(fieldGroup(`member since ${new Date(user.createdAt).toLocaleDateString()}`, 'Joined'));
  scroll.appendChild(fields);

  if (!isMe) {
    scroll.appendChild(
      el('div', 'set-group-title', commonGroups.length ? `Common groups · ${commonGroups.length}` : 'No common groups'),
    );

    if (commonGroups.length) {
      const list = el('div', 'set-card profile-groups');
      for (const g of commonGroups) {
        const row = el('button', 'profile-group');
        row.type = 'button';
        const gAvatar = avatarEl(g.id, g.name, 32);
        gAvatar.classList.add('group-avatar');
        const gName = el('span', 'profile-group-name', g.name);
        const chev = el('span', 'profile-group-chev');
        setIcon(chev, 'back');
        chev.classList.add('icon-flip');
        row.append(gAvatar, gName, chev);
        row.addEventListener('click', () => {
          close();
          void openChat(g.id);
        });
        list.appendChild(row);
      }
      scroll.appendChild(list);
    }

  }
}
