// WebKitGTK and WebView2 forward non-persistent notifications to the host.
// The window stays alive in the tray, including its per-chat click handlers.
const visible = new Map<number, { notice: Notification; count: number }>();

export function closeDesktopNotice(chatId: number): void {
  const previous = visible.get(chatId);
  if (!previous) return;
  visible.delete(chatId);
  previous.notice.close();
}

export function closeDesktopNotices(): void {
  for (const id of visible.keys()) closeDesktopNotice(id);
}

export function desktopNotice(chatId: number, title: string, preview: string, silent: boolean): boolean {
  const count = (visible.get(chatId)?.count ?? 0) + 1;
  closeDesktopNotice(chatId);
  try {
    const notice = new Notification(title, {
      body: count === 1 && preview ? preview : `${count} new message${count === 1 ? '' : 's'}`,
      // WebKitGTK exposes the tag but does not expose Notification.silent.
      tag: `chat-${chatId}${silent ? '-silent' : ''}`, silent, icon: '/notify-icon.png',
    });
    visible.set(chatId, { notice, count });
    notice.onclose = notice.onerror = () => {
      if (visible.get(chatId)?.notice === notice) visible.delete(chatId);
    };
    notice.onclick = () => {
      if (visible.get(chatId)?.notice !== notice) return;
      closeDesktopNotice(chatId);
      // WebView2 needs an explicit request to restore a hidden WinForms window.
      // WebKitGTK already restores its window in the native notification action.
      const host = window as Window & { chrome?: { webview?: { postMessage: (value: string) => void } } };
      host.chrome?.webview?.postMessage('ezchatpulse:activate');
      window.dispatchEvent(new CustomEvent('chatpulse:open-chat', { detail: { chatId } }));
    };
    return true;
  } catch {
    return false;
  }
}
