import { api, authedFileUrl, type AudioTrack } from '../api';
import type { UIMessage } from '../types';
import { setIcon, setIconLabel } from './icons';
import { openModal, toast } from './toast';
import './player.css';

const KEY = 'chatpulse.radio.v1';
interface SavedRadio {
  userId: number;
  chatId: number;
  source: 'chat' | 'file';
  queue: number[];
  index: number;
  position: number;
  volume: number;
}

function control(label: string, symbol: string, click: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn';
  button.title = label;
  button.setAttribute('aria-label', label);
  setIcon(button, symbol);
  button.onclick = click;
  return button;
}

function slider(label: string, max: number): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '0';
  input.max = String(max);
  input.step = '0.01';
  input.value = '0';
  input.setAttribute('aria-label', label);
  return input;
}

class Radio {
  private readonly audio = new Audio();
  private readonly bar = document.createElement('section');
  private readonly title = document.createElement('button');
  private readonly seek = slider('Seek', 1);
  private readonly toggle = control('Play', 'play', () => this.togglePlay());
  private readonly previous = control('Previous', 'previous', () => this.select(this.index - 1));
  private readonly next = control('Next', 'next', () => this.select(this.index + 1));
  private userId = 0;
  private chatId = 0;
  private tracks: AudioTrack[] = [];
  private index = 0;
  private source: SavedRadio['source'] = 'file';
  private revision = 0;
  private pendingPosition = 0;
  private lastSave = 0;
  private sheet?: HTMLElement;
  private dismiss?: () => void;

  mount(host: HTMLElement, userId: number): void {
    if (this.bar.isConnected) return;
    this.userId = userId;
    this.bar.className = 'radio-bar hidden';
    this.bar.tabIndex = 0;
    this.bar.setAttribute('aria-label', 'Radio');
    this.title.className = 'radio-title';
    this.title.onclick = () => this.openSheet();
    this.bar.onkeydown = e => {
      if (e.code !== 'Space' && e.key !== ' ') return;
      e.preventDefault();
      if (!e.repeat) this.togglePlay();
    };
    this.seek.className = 'radio-seek';
    this.seek.oninput = () => this.jump(this.seek.valueAsNumber);
    this.bar.append(this.previous, this.toggle, this.next, this.title,
      control('Close Radio', 'cancel', () => this.close()), this.seek);
    host.append(this.audio, this.bar);
    this.audio.onloadedmetadata = () => {
      this.seek.disabled = false;
      this.seek.max = String(this.audio.duration);
      if (this.pendingPosition) this.jump(this.pendingPosition);
      this.pendingPosition = 0;
      this.progress();
    };
    this.audio.ontimeupdate = () => {
      this.progress();
      if (Date.now() - this.lastSave >= 5000) this.save();
    };
    this.audio.onplay = () => this.paintPlayback();
    this.audio.onpause = () => { this.paintPlayback(); this.save(); };
    this.audio.onvolumechange = () => this.save();
    this.audio.onended = () => {
      if (this.index + 1 < this.tracks.length) this.select(this.index + 1);
      else this.jump(0);
    };
    this.audio.onerror = () => {
      if (this.audio.hasAttribute('src')) this.unavailable();
    };
    window.addEventListener('pagehide', () => this.save());
    window.addEventListener('chatpulse:file-expired', event => {
      const id = (event as CustomEvent<number>).detail;
      if (!this.tracks.some(track => track.fileId === id)) return;
      const current = this.tracks[this.index]!;
      if (current.fileId === id) {
        this.close();
        return;
      }
      this.tracks = this.tracks.filter(track => track.fileId !== id);
      this.index = this.tracks.indexOf(current);
      this.paintTrack(current);
      this.save();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.save();
    });
    void this.restore();
  }

  start(chatId: number, tracks: AudioTrack[], source: SavedRadio['source']): void {
    this.chatId = chatId;
    this.tracks = tracks;
    this.source = source;
    this.select(0);
  }

  private release(): void {
    const url = this.audio.getAttribute('src');
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (url) URL.revokeObjectURL(url);
  }

  private select(index: number, play = true, position = 0): void {
    const track = this.tracks[index];
    if (!track) return;
    const revision = ++this.revision;
    this.release();
    this.index = index;
    this.pendingPosition = position;
    this.bar.classList.remove('hidden');
    this.seek.disabled = this.toggle.disabled = true;
    this.seek.value = '0';
    this.paintTrack(track);
    this.paintPlayback();
    this.mediaSession(track);
    this.save();
    void authedFileUrl(`/api/files/${track.fileId}`, false).then(url => {
      // Skipping or closing while the request is in flight must not restart it.
      if (this.revision !== revision) return URL.revokeObjectURL(url);
      this.audio.src = url;
      this.toggle.disabled = false;
      if (play) this.play();
    }).catch(() => {
      if (this.revision === revision) this.unavailable();
    });
  }

  private paintTrack(track: AudioTrack): void {
    this.previous.disabled = this.index === 0;
    this.next.disabled = this.index === this.tracks.length - 1;
    this.title.textContent = `Radio · ${track.name}`;
    if (this.source === 'chat') {
      const source = document.createElement('small');
      source.textContent = `This chat · ${this.index + 1} / ${this.tracks.length}`;
      this.title.append(source);
    }
    this.paintSheet();
  }

  private unavailable(): void {
    this.toggle.disabled = true;
    this.title.textContent = 'Radio · File unavailable';
    toast('This audio file could not be played.', 'error');
  }

  private play(): void {
    if (this.toggle.disabled) return;
    void this.audio.play().catch(error => {
      if (error.name === 'NotAllowedError') toast('Press Play to start Radio.');
    });
  }

  private togglePlay(): void {
    if (this.audio.paused) this.play();
    else this.audio.pause();
  }

  private jump(position: number): void {
    if (!Number.isFinite(this.audio.duration)) return;
    this.audio.currentTime = Math.min(this.audio.duration, Math.max(0, position));
    this.save();
  }

  private progress(): void {
    const { currentTime, duration } = this.audio;
    this.seek.value = String(currentTime);
    if (navigator.mediaSession?.setPositionState && Number.isFinite(duration) && duration > 0) {
      navigator.mediaSession.setPositionState({ duration, position: Math.min(currentTime, duration) });
    }
  }

  private paintPlayback(): void {
    const paused = this.audio.paused;
    setIcon(this.toggle, paused ? 'play' : 'pause');
    this.toggle.title = paused ? 'Play' : 'Pause';
    this.toggle.setAttribute('aria-label', this.toggle.title);
    if (navigator.mediaSession) navigator.mediaSession.playbackState = !this.tracks.length ? 'none' : paused ? 'paused' : 'playing';
  }

  private mediaSession(track?: AudioTrack): void {
    const session = navigator.mediaSession;
    if (!session) return;
    if ('MediaMetadata' in window) {
      session.metadata = track ? new MediaMetadata({ title: track.name, artist: track.sender || 'Radio', album: 'Radio' }) : null;
    }
    const handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
      play: () => this.play(),
      pause: () => this.audio.pause(),
      nexttrack: () => this.select(this.index + 1),
      previoustrack: () => this.select(this.index - 1),
      seekto: e => this.jump(e.seekTime ?? 0),
      seekbackward: e => this.jump(this.audio.currentTime - (e.seekOffset ?? 10)),
      seekforward: e => this.jump(this.audio.currentTime + (e.seekOffset ?? 10)),
    };
    for (const action of Object.keys(handlers) as MediaSessionAction[]) {
      try { session.setActionHandler(action, track ? handlers[action]! : null); }
      catch { /* support for individual actions varies by browser */ }
    }
  }

  private openSheet(): void {
    if (this.sheet) return;
    this.sheet = document.createElement('div');
    this.sheet.className = 'radio-sheet';
    this.paintSheet();
    this.dismiss = openModal(this.sheet, { onClose: () => {
      this.sheet = undefined;
      this.dismiss = undefined;
    } });
  }

  private paintSheet(): void {
    const sheet = this.sheet;
    const current = this.tracks[this.index];
    if (!sheet || !current) return;
    const heading = document.createElement('header');
    heading.append(`Radio · ${this.source === 'chat' ? 'this chat' : 'this file'}`,
      control('Close', 'cancel', () => this.dismiss?.()));
    const name = document.createElement('h2');
    name.textContent = current.name;
    const sender = document.createElement('span');
    sender.textContent = current.sender;
    const volume = slider('Volume', 1);
    volume.value = String(this.audio.volume);
    volume.oninput = () => { this.audio.volume = volume.valueAsNumber; };
    const label = document.createElement('label');
    label.append('Volume', volume);
    const queue = document.createElement('div');
    queue.className = 'radio-queue';
    this.tracks.forEach((track, i) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.textContent = track.name;
      row.setAttribute('aria-current', String(i === this.index));
      row.onclick = () => this.select(i);
      queue.append(row);
    });
    sheet.replaceChildren(heading, name, sender, label, queue);
    queue.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }

  private save(): void {
    if (!this.tracks.length) return;
    const saved: SavedRadio = {
      userId: this.userId, chatId: this.chatId, source: this.source,
      queue: this.tracks.map(t => t.fileId), index: this.index,
      position: this.pendingPosition || this.audio.currentTime, volume: this.audio.volume,
    };
    this.lastSave = Date.now();
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* private browsing */ }
  }

  private async restore(): Promise<void> {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as SavedRadio | null;
      if (!saved || saved.userId !== this.userId || !Array.isArray(saved.queue) || !Number.isSafeInteger(saved.chatId)) return;
      // Recheck membership and availability; never persist names, URLs or tokens.
      const { tracks } = await api.chatAudio(saved.chatId);
      if (this.revision) return;
      const visible = new Map(tracks.map(track => [track.fileId, track]));
      const current = saved.queue[saved.index];
      if (!current || !visible.has(current)) return;
      const queue = saved.queue.filter(id => visible.has(id));
      this.chatId = saved.chatId;
      this.source = saved.source;
      this.tracks = queue.map(id => visible.get(id)!);
      this.audio.volume = Math.min(1, Math.max(0, saved.volume));
      const index = saved.queue.slice(0, saved.index).filter(id => visible.has(id)).length;
      this.select(index, false, Number.isFinite(saved.position) ? saved.position : 0);
    } catch { /* offline, removed from chat, or invalid stored state */ }
  }

  private close(): void {
    this.save();
    this.revision++;
    this.tracks = [];
    this.dismiss?.();
    this.release();
    this.mediaSession();
    this.paintPlayback();
    this.title.textContent = '';
    this.bar.classList.add('hidden');
  }
}

export const radio = new Radio();

export function playAudioMessage(msg: UIMessage, sender: string): HTMLButtonElement {
  const file = msg.file!;
  const button = control(`Play ${file.name}`, 'play', () => {
    radio.start(msg.chatId, [{ fileId: file.id, name: file.name, sender }], 'file');
  });
  button.classList.add('radio-play');
  return button;
}

export function chatRadioRow(chatId: number, close: () => void): HTMLElement {
  const row = document.createElement('button');
  row.className = 'ci-card radio-chat hidden';
  row.type = 'button';
  void api.chatAudio(chatId).then(({ tracks }) => {
    if (!tracks.length) return;
    setIconLabel(row, 'play', `Radio · this chat (${tracks.length})`);
    row.classList.remove('hidden');
    row.onclick = () => {
      close();
      radio.start(chatId, tracks, 'chat');
    };
  }).catch(() => { /* An unavailable queue must not block opening chat info. */ });
  return row;
}
