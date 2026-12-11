// "Saved just now" pill next to the composer, so the user can trust that saving works.
import { findComposerBox } from '../content/adapter';
import { bus } from '../content/bus';
import { h, type UiRoot } from './root';

type Mode = 'hidden' | 'saved' | 'working' | 'paused' | 'error';

function ago(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 10) return 'Saved just now';
  if (s < 60) return `Saved ${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `Saved ${m} min ago`;
  return `Saved ${Math.round(m / 60)} h ago`;
}

export function mountIndicator(root: UiRoot): void {
  const dot = h('span', { class: 'dot', 'aria-hidden': 'true' });
  const label = document.createTextNode('');
  const pill = h('div', { class: 'pill', role: 'status', 'aria-live': 'polite', hidden: true }, dot, label);
  root.container.appendChild(pill);

  let composer: HTMLElement | null = null;
  let mode: Mode = 'hidden';
  let savedAt = 0;
  let message = '';
  let raf = 0;
  let barVisible = false;

  const position = (): void => {
    raf = 0;
    if (!composer?.isConnected) {
      pill.hidden = true;
      return;
    }
    const rect = findComposerBox(composer).getBoundingClientRect();
    const height = pill.offsetHeight || 20;
    const above = rect.top - height - 6;
    pill.style.left = `${Math.max(8, rect.left + 12)}px`;
    pill.style.top = `${above >= 4 ? above : rect.bottom + 4}px`;
  };
  const queuePosition = (): void => {
    if (!raf) raf = requestAnimationFrame(position);
  };

  const render = (): void => {
    // The send confirmation bar takes the same spot above the composer.
    pill.hidden = mode === 'hidden' || !composer?.isConnected || barVisible;
    pill.classList.toggle('error', mode === 'error');
    pill.classList.toggle('paused', mode === 'paused');
    if (mode === 'saved') label.data = ago(savedAt);
    else if (mode === 'working') label.data = message;
    else if (mode === 'paused') label.data = 'Saving is paused';
    else if (mode === 'error') label.data = message;
    if (!pill.hidden) queuePosition();
  };

  bus.on('composer', (el) => {
    composer = el;
    render();
  });
  bus.on('guard', (g) => {
    barVisible = g.visible;
    render();
  });
  bus.on('status', (s) => {
    if (s.kind === 'saved') {
      mode = 'saved';
      savedAt = s.at;
    } else if (s.kind === 'working') {
      mode = 'working';
      message = s.message;
    } else if (s.kind === 'paused') {
      mode = 'paused';
    } else if (s.kind === 'idle') {
      mode = 'hidden';
    } else {
      mode = 'error';
      message = s.message;
    }
    render();
  });

  window.addEventListener('resize', queuePosition, { passive: true });
  window.addEventListener('scroll', queuePosition, { passive: true, capture: true });
  // Refresh the "x min ago" text and follow the composer as it grows.
  window.setInterval(() => {
    if (mode !== 'hidden') render();
  }, 10_000);
}
