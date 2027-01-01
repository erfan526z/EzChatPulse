import type { Lifetime } from '../types';
import './lifetime.css';

export function lifetimePicker(image: boolean) {
  const element = document.createElement('div');
  element.className = 'set-chips file-lifetime';
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'File lifetime');
  let value: Lifetime = image ? 'temporary' : 'kept';
  function choose(next: Lifetime): void {
    value = next;
    for (const option of element.querySelectorAll('button')) {
      const selected = value === option.value;
      option.classList.toggle('on', selected);
      option.setAttribute('aria-pressed', String(selected));
    }
  }
  for (const lifetime of ['temporary', 'kept'] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'set-chip';
    button.textContent = lifetime === 'temporary' ? 'Temporary' : 'My cloud';
    button.value = lifetime;
    button.onclick = () => choose(lifetime);
    element.append(button);
  }
  choose(value);
  return { element, get value() { return value; } };
}
