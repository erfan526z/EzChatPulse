import './tokens.css';
import './styles.css';
import { api, getToken, setToken } from './api';
import { disablePush } from './push';
import { store } from './store';
import { socket } from './ws';
import { closeActiveChat, refreshChats, openChat } from './actions';
import { mountLogin } from './ui/login';
import { mountSidebar } from './ui/sidebar';
import { mountChatPane } from './ui/chat';
import { radio } from './ui/player';
import { applyAccent, initTheme } from './ui/theme';
import { mountIcons } from './ui/icons';
import { initNotifications, closeForActiveChat, ensureNotifications } from './ui/notifications';

// the sprite must exist before any icon is built
mountIcons();

const loginView = document.querySelector<HTMLDivElement>('#login-view')!;
const mainView = document.querySelector<HTMLDivElement>('#main-view')!;
const emptyState = document.querySelector<HTMLDivElement>('#empty-state')!;

function showLogin(): void {
  loginView.classList.remove('hidden');
  mainView.classList.add('hidden');
  emptyState.classList.add('hidden');
}

function showMain(): void {
  loginView.classList.add('hidden');
  mainView.classList.remove('hidden');
}

async function enterApp(): Promise<void> {
  showMain();
  radio.mount(mainView, store.state.session!.user.id);
  socket.connect();
  initNotifications();
  try {
    await refreshChats();
  } catch (err) {
    console.warn('initial chat load failed:', err);
  }

  // a notification click that had to open a fresh tab carries the chat id in
  // the query string; a click on an already-open tab arrives as an event
  const wanted = Number(new URLSearchParams(location.search).get('open'));
  if (Number.isSafeInteger(wanted) && wanted > 0) {
    history.replaceState(null, '', location.pathname);
    if (store.state.chats.has(wanted)) void openChat(wanted);
  }
  window.addEventListener('chatpulse:open-chat', (event) => {
    const chatId = (event as CustomEvent<{ chatId: number }>).detail?.chatId;
    if (store.state.chats.has(chatId)) void openChat(chatId);
  });
  // coming back to the tab means the open conversation is read
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') closeForActiveChat();
  });
}

/** Keep the app the size of the *visible* area.
 *
 * Chrome honours `interactive-widget=resizes-content` (layout shrinks with the
 * keyboard); Firefox Android does not, so the keyboard merely pans the page and
 * the header scrolls away. Pinning --app-height to the visual viewport makes
 * both behave the same: the app gets shorter instead of sliding up. */
function pinAppHeight(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const set = (): void => {
    document.documentElement.style.setProperty('--app-height', `${Math.round(vv.height)}px`);
  };
  set();
  vv.addEventListener('resize', set);
}

async function boot(): Promise<void> {
  // before anything paints: theme from this device, accent from the account
  initTheme();
  pinAppHeight();
  // register the worker on every load, logged in or not: it serves
  // notification clicks, and a registered worker is what makes the app
  // installable — Chrome will not offer install without one
  void ensureNotifications();
  mountSidebar((chatId) => {
    void openChat(chatId);
  });
  mountChatPane();

  // Esc closes the open chat (unless a modal, the lightbox or a screen is up)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // an overlay owns Escape: a modal, the lightbox, or an info/settings screen
    if (document.querySelector('#modal-root .modal-overlay, #lightbox:not(.hidden), .settings-screen.show')) return;
    if (store.state.activeChatId != null) closeActiveChat();
  });

  const token = getToken();
  if (!token) {
    void disablePush().catch(() => {});
    showLogin();
    return;
  }
  try {
    const { user, requireVerifiedEmail } = await api.me();
    applyAccent(user.accent ?? null);
    store.setSession({ token, user });
    store.setRequireVerifiedEmail(Boolean(requireVerifiedEmail));
    await enterApp();
  } catch {
    void disablePush().catch(() => {});
    setToken(null);
    showLogin();
  }
}

mountLogin(() => {
  void enterApp();
});

void boot();
