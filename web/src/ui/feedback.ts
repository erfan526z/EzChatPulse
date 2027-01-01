import { api } from '../api';
import { openModal, toast } from './toast';

const KINDS: Array<[string, string]> = [
  ['bug', 'Report a bug'],
  ['idea', 'Suggest an idea'],
  ['other', 'Something else'],
];

/** Menu → Feedback: a type, a title and a description, stored for the admins. */
export function openFeedbackDialog(): void {
  const root = document.createElement('div');
  root.className = 'feedback-modal';

  const title = document.createElement('h2');
  title.className = 'feedback-title';
  title.textContent = 'Feedback';

  const kindLabel = document.createElement('label');
  kindLabel.className = 'feedback-field';
  kindLabel.append('Type');
  const kind = document.createElement('select');
  kind.id = 'feedback-kind';
  for (const [value, label] of KINDS) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    kind.append(option);
  }
  kindLabel.append(kind);

  const titleLabel = document.createElement('label');
  titleLabel.className = 'feedback-field';
  titleLabel.append('Title');
  const subject = document.createElement('input');
  subject.id = 'feedback-title';
  subject.type = 'text';
  subject.maxLength = 120;
  subject.placeholder = 'Short summary';
  titleLabel.append(subject);

  const bodyLabel = document.createElement('label');
  bodyLabel.className = 'feedback-field';
  bodyLabel.append('Description');
  const description = document.createElement('textarea');
  description.id = 'feedback-body';
  description.rows = 5;
  description.maxLength = 4000;
  description.placeholder = 'What happened, or what would you like to see?';
  bodyLabel.append(description);

  const actions = document.createElement('div');
  actions.className = 'confirm-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.id = 'feedback-cancel';
  cancel.className = 'confirm-cancel';
  cancel.textContent = 'Cancel';
  const send = document.createElement('button');
  send.type = 'button';
  send.id = 'feedback-send';
  send.className = 'confirm-send';
  send.textContent = 'Send';
  actions.append(cancel, send);

  root.append(title, kindLabel, titleLabel, bodyLabel, actions);
  const close = openModal(root);
  cancel.onclick = close;
  requestAnimationFrame(() => subject.focus());

  send.onclick = async () => {
    const heading = subject.value.trim();
    const text = description.value.trim();
    if (!heading || !text) {
      toast('Add a title and a description', 'error');
      (heading ? description : subject).focus();
      return;
    }
    send.disabled = true;
    try {
      await api.feedback({ kind: kind.value, title: heading, body: text });
      close();
      toast('Thanks — feedback sent');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not send feedback', 'error');
    } finally {
      send.disabled = false;
    }
  };
}
