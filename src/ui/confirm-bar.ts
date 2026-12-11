// The "Send this message?" bar attached to the composer. Focus never leaves the composer:
// the bar's buttons swallow mousedown, so clicking them does not steal focus or blur the editor.
import { findComposerBox } from '../content/adapter';
import { bus } from '../content/bus';
import { h, type UiRoot } from './root';

export interface ConfirmBarOptions {
  chars: number;
  /** Files attached to the message. */
  files: number;
  timeoutMs: number;
  onSend: () => void;
  onCancel: () => void;
}

export interface ConfirmBar {
  show(options: ConfirmBarOptions): void;
  hide(): void;
}

export function mountConfirmBar(root: UiRoot): ConfirmBar {
  const kbd = (label: string): HTMLElement => h('kbd', {}, label);

  const count = h('span', { class: 'bar-count' });
  const sendBtn = h('button', { class: 'btn bar-send', type: 'button' }, 'Send');
  const cancelBtn = h('button', { class: 'btn', type: 'button' }, 'Cancel');
  const bar = h(
    'div',
    { class: 'bar', role: 'alert', hidden: true },
    h(
      'span',
      { class: 'bar-msg' },
      h('strong', {}, 'Send this message?'),
      ' ',
      kbd('Enter'),
      ' to send, ',
      kbd('Esc'),
      ' to cancel',
    ),
    count,
    h('span', { class: 'bar-actions' }, sendBtn, cancelBtn),
  );
  root.container.appendChild(bar);

  let composer: HTMLElement | null = null;
  let timer = 0;
  let raf = 0;
  let current: ConfirmBarOptions | null = null;

  bus.on('composer', (el) => (composer = el));

  const position = (): void => {
    raf = 0;
    if (bar.hidden) return;
    if (!composer?.isConnected) {
      current?.onCancel();
      return;
    }
    const rect = findComposerBox(composer).getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 280), 620);
    const height = bar.offsetHeight || 36;
    const above = rect.top - height - 8;
    bar.style.width = `${width}px`;
    bar.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    bar.style.top = `${above >= 4 ? above : rect.bottom + 6}px`;
  };
  const queuePosition = (): void => {
    if (!raf) raf = requestAnimationFrame(position);
  };
  window.addEventListener('resize', queuePosition, { passive: true });
  window.addEventListener('scroll', queuePosition, { passive: true, capture: true });

  // Keep focus in the composer when the bar's buttons are pressed.
  bar.addEventListener('mousedown', (e) => e.preventDefault());
  sendBtn.addEventListener('click', () => current?.onSend());
  cancelBtn.addEventListener('click', () => current?.onCancel());

  return {
    show(options) {
      current = options;
      const parts: string[] = [];
      if (options.chars > 0) parts.push(`${options.chars.toLocaleString()} character${options.chars === 1 ? '' : 's'}`);
      if (options.files > 0) parts.push(`${options.files} file${options.files === 1 ? '' : 's'}`);
      count.textContent = parts.join(', ');
      bar.hidden = false;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => current?.onCancel(), options.timeoutMs);
      queuePosition();
      bus.emit('guard', { visible: true });
    },
    hide() {
      window.clearTimeout(timer);
      current = null;
      bar.hidden = true;
      bus.emit('guard', { visible: false });
    },
  };
}
