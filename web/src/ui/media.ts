import { authedFileUrl, isAnimatedBlob } from '../api';
import type { FileDTO } from '../types';
import { pushBackLayer } from './back-stack';
import { icon, setIcon } from './icons';
import { toast } from './toast';
import './media.css';

const KEY = 'chatpulse.autoplay.v1';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let enabled = localStorage.getItem(KEY) !== 'off';
const pictures = new WeakMap<Element, () => void>();

function refreshMotion(): void {
  for (const node of document.querySelectorAll('.animated-picture')) pictures.get(node)?.();
}
reduced.addEventListener('change', refreshMotion);
window.addEventListener('storage', e => {
  if (e.key !== KEY) return;
  enabled = e.newValue !== 'off';
  refreshMotion();
});

export function autoplayControl(toggle: (initial: boolean, change: (on: boolean) => void) => HTMLButtonElement): HTMLElement {
  const control = toggle(enabled, on => {
    enabled = on;
    localStorage.setItem(KEY, on ? 'on' : 'off');
    refreshMotion();
  });
  control.setAttribute('aria-label', 'Autoplay animated media');
  return control;
}

function badge(): HTMLElement {
  const play = document.createElement('span');
  play.className = 'media-badge';
  play.append(icon('play'));
  return play;
}

/**
 * A portrait picture would leave the bubble wider than the picture itself.
 * It takes a fixed frame width, the bubble shrinks to that width (so a caption
 * wraps underneath instead of leaving gutters), and the extra height is cropped
 * — the lightbox still shows the whole picture.
 */
function markTall(media: HTMLImageElement | HTMLCanvasElement, width: number, height: number): void {
  if (height <= width || width < 160) return;
  media.classList.add('tall');
  media.style.width = `${Math.min(240, width)}px`;
  syncTallFrame(media);
}

/** The frame width also lives on the bubble so its CSS can size the bubble. */
function syncTallFrame(media: HTMLImageElement | HTMLCanvasElement): void {
  const bubble = media.closest<HTMLElement>('.msg-bubble');
  if (!bubble) return;
  bubble.style.setProperty('--tall-w', media.style.width || '15rem');
  media.closest('.media-preview')?.classList.add('tall');
}

function still(source: HTMLVideoElement | HTMLImageElement): HTMLCanvasElement {
  const width = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const height = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  const scale = Math.min(1, 512 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  // Canvas uses the default (first) frame of an animated HTMLImageElement.
  canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Small previews outside the conversation also honour the motion preference.
 * The local file in the send dialog has no server-provided animation flag yet. */
export async function setImagePreview(img: HTMLImageElement, src: string): Promise<void> {
  if (enabled && !reduced.matches) {
    img.src = src;
    return;
  }
  const preview = new Image();
  preview.src = src;
  await preview.decode();
  if (img.isConnected) img.src = still(preview).toDataURL();
}

function animatedPicture(image: HTMLImageElement, file: FileDTO): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'media-preview animated-picture';
  let poster: HTMLCanvasElement | undefined;
  function show(run: boolean): void {
    button.setAttribute('aria-label', `${run ? 'Open' : 'Play'} ${file.name}`);
    if (run) {
      button.replaceChildren(image);
      markTall(image, image.naturalWidth, image.naturalHeight);
    } else {
      poster ??= still(image);
      button.replaceChildren(poster, badge());
      markTall(poster, poster.width, poster.height);
    }
    button.onclick = () => run ? openLightbox(file) : show(true);
  }
  const refresh = () => show(enabled && !reduced.matches);
  pictures.set(button, refresh);
  refresh();
  return button;
}

export function imageBubble(file: FileDTO): HTMLElement {
  const img = document.createElement('img');
  img.alt = file.name;
  img.loading = 'lazy';
  // A new cache key avoids old immutable WebP thumbnails with missing frames.
  const url = new URL(file.thumbUrl ?? file.url, location.origin);
  if (['image/gif', 'image/png', 'image/apng', 'image/webp'].includes(file.mime)) url.searchParams.set('motion', '1');
  void authedFileUrl(url.pathname + url.search).then(async src => {
    if (isAnimatedBlob(src)) {
      // Decode off-screen so an opt-out never flashes a moving frame.
      const animation = new Image();
      animation.alt = file.name;
      animation.src = src;
      await animation.decode();
      img.replaceWith(animatedPicture(animation, file));
    } else {
      img.onload = () => markTall(img, img.naturalWidth, img.naturalHeight);
      img.src = src;
      img.onclick = () => openLightbox(file);
    }
  }).catch(() => {
    img.classList.add('img-error');
    img.title = 'Failed to load image';
  });
  return img;
}

/** Decode one frame only when the poster is on screen. The authenticated
 * response is privately cached by the browser; release the decoder and URL. */
export function videoPoster(file: FileDTO): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'media-preview video-poster';
  button.setAttribute('aria-label', `Open video ${file.name}`);
  button.append(badge());
  button.onclick = () => openLightbox(file);
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    void authedFileUrl(file.url, false).then(src => {
      if (!button.isConnected) return URL.revokeObjectURL(src);
      const preview = document.createElement('video');
      preview.muted = true;
      preview.playsInline = true;
      preview.preload = 'auto';
      function release(): void {
        preview.onloadeddata = preview.onerror = preview.onresize = null;
        preview.removeAttribute('src');
        preview.load();
        URL.revokeObjectURL(src);
      }
      // A poster is only worth keeping if it has pixels: some browsers report
      // loadeddata before the dimensions are known, and in headless Chrome the
      // first drawImage can paint an empty frame. Try again until it sticks.
      function draw(): boolean {
        if (button.querySelector('canvas')) return true;
        if (!preview.videoWidth || !preview.videoHeight) return false;
        const canvas = still(preview);
        if (!(canvas.getContext('2d')?.getImageData(0, 0, 1, 1).data[3] ?? 0)) return false;
        button.prepend(canvas);
        release();
        return true;
      }
      let retries = 0;
      function retry(): void {
        if (draw() || retries++ > 20) {
          if (!button.querySelector('canvas')) release();
          return;
        }
        window.setTimeout(retry, 100);
      }
      preview.onloadeddata = () => {
        if (draw()) return;
        // a presented frame is the reliable signal, when the browser has it
        if ('requestVideoFrameCallback' in preview) {
          preview.requestVideoFrameCallback(() => { if (!button.querySelector('canvas')) retry(); });
        }
        preview.onresize = () => { if (draw()) preview.onresize = null; };
        retry();
      };
      preview.onerror = release;
      preview.src = src;
    }).catch(() => { /* Keep the open control and the download link. */ });
  });
  observer.observe(button);
  return button;
}

let closeActive: (() => void) | undefined;

function openLightbox(file: FileDTO): void {
  closeActive?.();
  const box = document.querySelector<HTMLElement>('#lightbox')!;
  const media = file.mime.startsWith('video/') ? document.createElement('video') : new Image();
  if (media instanceof HTMLVideoElement) {
    media.controls = true;
    media.playsInline = true;
    media.preload = 'metadata';
    media.setAttribute('aria-label', file.name);
  } else media.alt = file.name;
  const dismiss = document.createElement('button');
  dismiss.className = 'lb-close';
  dismiss.setAttribute('aria-label', 'Close');
  setIcon(dismiss, 'cancel');
  box.replaceChildren(media, dismiss);
  box.classList.remove('hidden');
  const drop = pushBackLayer(close);
  function close(): void {
    if (closeActive !== close) return;
    closeActive = undefined;
    if (media instanceof HTMLVideoElement) {
      media.pause();
      if (media.src) URL.revokeObjectURL(media.src);
      media.removeAttribute('src');
      media.load();
    }
    box.classList.add('hidden');
    box.replaceChildren();
    box.onclick = null;
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('chatpulse:file-expired', onExpired);
    drop();
  }
  function onExpired(event: Event): void {
    if ((event as CustomEvent<number>).detail === file.id) close();
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') close();
  }
  closeActive = close;
  document.addEventListener('keydown', onKey);
  window.addEventListener('chatpulse:file-expired', onExpired);
  box.onclick = e => { if (e.target === box) close(); };
  dismiss.onclick = close;
  dismiss.focus();
  void authedFileUrl(file.url, media instanceof HTMLImageElement).then(src => {
    if (closeActive === close) media.src = src;
    else if (media instanceof HTMLVideoElement) URL.revokeObjectURL(src);
  }).catch(() => {
    if (closeActive !== close) return;
    close();
    toast('Could not open media', 'error');
  });
}
