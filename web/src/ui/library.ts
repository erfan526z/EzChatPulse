import { api, authedFileUrl, forgetFile } from '../api';
import { store } from '../store';
import { socket } from '../ws';
import type { FileDTO, UIChat } from '../types';
import { pushBackLayer } from './back-stack';
import { formatBytes } from './format';
import { icon, setIconLabel } from './icons';
import { setImagePreview } from './media';
import { confirmDialog, openModal, toast } from './toast';
import './library.css';

/** Pick a chat to send a cloud file to (newest activity first). */
function pickChat(): Promise<UIChat | null> {
  const root = document.createElement('div');
  root.className = 'group-modal share-modal';
  const title = document.createElement('h2');
  title.textContent = 'Send to…';
  const list = document.createElement('div');
  list.className = 'share-list';
  root.append(title, list);
  const chats = [...store.state.chats.values()].sort(
    (a, b) => (b.lastMessage?.createdAt ?? 0) - (a.lastMessage?.createdAt ?? 0),
  );
  if (!chats.length) {
    const empty = document.createElement('p');
    empty.className = 'set-hint';
    empty.textContent = 'No chats yet.';
    list.append(empty);
  }
  return new Promise(resolve => {
    let picked: UIChat | null = null;
    const close = openModal(root, { onClose: () => resolve(picked) });
    for (const chat of chats) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'gm-result share-chat';
      row.textContent = store.chatTitle(chat);
      row.onclick = () => {
        picked = chat;
        close();
      };
      list.append(row);
    }
  });
}

/** Send a file that is already in my cloud to a chat (no re-upload). */
async function shareFile(file: FileDTO): Promise<void> {
  const chat = await pickChat();
  if (!chat) return;
  const kind = file.mime.startsWith('image/') ? 'image' : 'file';
  const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  socket.send({ t: 'msg.send', cid: chat.id, tempId, kind, fileId: file.id, text: '' });
  toast(`Sent to ${store.chatTitle(chat)}`);
}

function action(label: string, symbol: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(symbol));
  return button;
}

export function unavailableFile(): HTMLElement {
  const tile = document.createElement('div');
  tile.className = 'file-unavailable';
  setIconLabel(tile, 'attach', 'File unavailable');
  return tile;
}

export function temporaryChip(): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'temporary-chip';
  chip.textContent = 'Temporary';
  return chip;
}

function usageBar(label: string, used: number, limit: number): HTMLElement {
  const row = document.createElement('div');
  const text = document.createElement('span');
  text.textContent = `${formatBytes(used)} / ${formatBytes(limit)}`;
  const bar = document.createElement('progress');
  bar.setAttribute('aria-label', label);
  bar.max = Math.max(1, limit);
  bar.value = used;
  row.append(label, text, bar);
  return row;
}

export function openLibrary(): void {
  const screen = document.createElement('div');
  screen.className = 'settings-screen library';
  screen.setAttribute('role', 'dialog');
  screen.setAttribute('aria-label', 'My cloud');
  const header = document.createElement('header');
  header.className = 'screen-top';
  const back = action('Back', 'back');
  const title = document.createElement('h1');
  title.className = 'screen-title';
  title.textContent = 'My cloud';
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.id = 'library-upload';
  picker.hidden = true;
  const upload = document.createElement('label');
  upload.htmlFor = picker.id;
  upload.className = 'library-upload';
  upload.tabIndex = 0;
  upload.setAttribute('role', 'button');
  setIconLabel(upload, 'upload', 'Upload');
  upload.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      picker.click();
    }
  };
  header.append(back, title, picker, upload);
  const scroller = document.createElement('div');
  scroller.className = 'set-scroll';
  const usage = document.createElement('div');
  usage.className = 'set-card library-usage';
  const list = document.createElement('div');
  list.className = 'set-card library-list';
  list.textContent = 'Loading…';
  scroller.append(usage, list);
  screen.append(header, scroller);
  document.body.append(screen);
  requestAnimationFrame(() => screen.classList.add('show'));

  const thumbs = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const img = entry.target as HTMLImageElement;
      thumbs.unobserve(img);
      void authedFileUrl(img.dataset.url!).then(url => setImagePreview(img, url)).catch(() => img.replaceWith(icon('attach')));
    }
  }, { root: scroller });

  let generation = 0;
  let scheduled: number | undefined;
  // Pool eviction can expire many rows at once while this screen is open.
  function onChange(event: Event): void {
    const id = (event as CustomEvent<number>).detail;
    if (!list.querySelector(`[data-file-id="${id}"]`)) return;
    window.clearTimeout(scheduled);
    scheduled = window.setTimeout(() => void refresh().catch(report), 100);
  }
  window.addEventListener('chatpulse:file-expired', onChange);
  window.addEventListener('chatpulse:file-kept', onChange);
  const drop = pushBackLayer(close);
  function close(): void {
    drop();
    generation++;
    thumbs.disconnect();
    window.clearTimeout(scheduled);
    window.removeEventListener('chatpulse:file-expired', onChange);
    window.removeEventListener('chatpulse:file-kept', onChange);
    document.removeEventListener('keydown', onKey);
    screen.remove();
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && !document.querySelector('.modal-overlay.show')) close();
  }
  document.addEventListener('keydown', onKey);
  back.onclick = close;

  function report(error: unknown): void {
    toast(error instanceof Error ? error.message : 'Could not update My cloud', 'error');
  }
  async function refresh(): Promise<void> {
    if (!screen.isConnected) return;
    window.clearTimeout(scheduled);
    const request = ++generation;
    const { files, usage: totals } = await api.library();
    if (generation !== request) return;
    usage.replaceChildren(
      usageBar('My cloud', totals.keptBytes, totals.keptLimitBytes),
      usageBar('Shared temporary pool', totals.temporaryBytes, totals.temporaryLimitBytes),
    );
    thumbs.disconnect();
    list.replaceChildren(...files.map(fileRow));
    if (!files.length) {
      const empty = document.createElement('p');
      empty.className = 'set-hint';
      empty.textContent = 'No files yet — anything you upload lands here.';
      list.append(empty);
    }
  }

  function fileRow(file: FileDTO): HTMLElement {
    const row = document.createElement('div');
    row.className = 'set-row library-file';
    row.dataset.fileId = String(file.id);
    const preview = document.createElement('span');
    preview.className = 'file-icon';
    if (file.mime.startsWith('image/')) {
      const img = document.createElement('img');
      img.alt = '';
      img.dataset.url = file.thumbUrl ?? file.url;
      preview.append(img);
      thumbs.observe(img);
    } else preview.append(icon('attach'));
    const meta = document.createElement('div');
    meta.className = 'file-meta';
    const name = document.createElement('div');
    name.className = 'file-name';
    name.dir = 'auto';
    name.textContent = name.title = file.name;
    const details = document.createElement('div');
    details.className = 'library-details';
    details.append(formatBytes(file.size));
    if (file.temporary) details.append(temporaryChip());
    meta.append(name, details);
    const share = action('Send to chat', 'forward');
    share.onclick = () => void shareFile(file);
    const download = action('Download', 'download');
    download.onclick = async () => {
      try {
        const a = document.createElement('a');
        a.download = file.name;
        a.href = await authedFileUrl(file.url);
        a.click();
      } catch (error) { report(error); }
    };
    row.append(preview, meta, share, download);
    if (file.temporary) {
      const keep = action('Keep', 'cloud');
      keep.onclick = async () => {
        try {
          await api.keepFile(file.id);
          store.changeFile(file.id, false);
          await refresh();
        } catch (error) { report(error); }
      };
      row.append(keep);
    }
    const remove = action('Delete', 'delete');
    remove.onclick = async () => {
      const warning = file.inMessages ? ' Messages will stay, but the file will be unavailable.' : '';
      if (!await confirmDialog('Delete file?', `Delete “${file.name}” permanently?${warning}`)) return;
      try {
        await api.deleteFile(file.id);
        forgetFile(file.id);
        store.changeFile(file.id, true);
        await refresh();
      } catch (error) { report(error); }
    };
    row.append(remove);
    return row;
  }

  picker.onchange = async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    picker.disabled = true;
    upload.textContent = 'Uploading…';
    try {
      await api.upload(file);
      await refresh();
    } catch (error) { report(error); }
    finally {
      picker.disabled = false;
      setIconLabel(upload, 'upload', 'Upload');
    }
  };
  void refresh().catch(error => {
    list.textContent = 'Could not load files.';
    report(error);
  });
}
