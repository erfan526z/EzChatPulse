import { icon } from './icons';

export interface ActionSpec {
  icon: string;
  label: string;
  onClick: () => void;
}

/**
 * The circle-buttons row under an info head (person or group): round icon
 * buttons with the label underneath, as in the original hand-drawn layouts.
 * Destructive actions (delete group) stay in the danger card instead.
 */
export function actionRow(actions: ActionSpec[]): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'ci-action-row';

  for (const action of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ci-action';
    btn.title = action.label;

    const circle = document.createElement('span');
    circle.className = 'ci-action-circle';
    circle.appendChild(icon(action.icon, { size: 22 }));

    const label = document.createElement('span');
    label.className = 'ci-action-label';
    label.textContent = action.label;

    btn.append(circle, label);
    btn.addEventListener('click', action.onClick);
    row.appendChild(btn);
  }

  return row;
}
