import sprite from '../icons.svg?raw';

/**
 * The icon set.
 *
 * The sprite is inlined into the document rather than referenced as a file:
 * a handful of icons cut a gap around a badge with an SVG mask, and
 * `url(#mask)` cannot resolve across a document boundary. Inlining also means
 * one HTTP request fewer and no flash of missing icons.
 *
 * Stroke values are deliberately NOT in the sprite — they live in the `.icon`
 * CSS rule, so every icon inherits the same weight, and a future "thicker"
 * decision is one number in one place.
 */

let mounted = false;

export function mountIcons(): void {
  if (mounted) return;
  const host = document.createElement('div');
  host.id = 'icon-sprite';
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  host.innerHTML = sprite;
  document.body.insertBefore(host, document.body.firstChild);
  mounted = true;
}

/**
 * Build one icon. `name` is the symbol without its `i-` prefix, e.g. `send`.
 * Decorative by default (aria-hidden); pass a label when it carries meaning
 * on its own and there is no adjacent text.
 */
export function icon(name: string, options: { size?: number; label?: string } = {}): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  if (options.label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', options.label);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  if (options.size) svg.style.setProperty('--icon-size', `${options.size}px`);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

/** Replace an element's content with a single icon (for glyph stand-ins). */
export function setIcon(el: Element, name: string, size?: number): void {
  el.textContent = '';
  el.appendChild(icon(name, size ? { size } : {}));
}

/** Icon followed by a text label — menu rows and list items. */
export function setIconLabel(el: Element, name: string, label: string): void {
  const text = document.createElement('span');
  text.textContent = label;
  el.replaceChildren(icon(name), text);
}
