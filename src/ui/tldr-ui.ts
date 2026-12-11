// A "TL;DR" button under each long Claude reply, with a collapsible card for the summary.
// Each reply gets its own small Shadow DOM host, placed right after the reply by the adapter.
import { mountAfterReply } from '../content/adapter';
import { bus } from '../content/bus';
import { replies } from '../content/replies';
import { autoRunnable, generateTldr, sourceLabel } from '../content/tldr';
import { callDb } from '../shared/messaging';
import { DEFAULT_SETTINGS, onSettingsChanged } from '../shared/settings';
import type { Settings, Tldr } from '../shared/types';
import { warn } from '../shared/util';
import { icon, type IconName } from './icons';
import { createInlineRoot, h } from './root';
import { renderSummary } from './summary-view';

type State = 'idle' | 'working' | 'done' | 'error';

function iconSpan(cls: string, name: IconName, size = 14): HTMLElement {
  const span = h('span', { class: cls });
  span.appendChild(icon(name, size));
  return span;
}

function iconButton(name: IconName, label: string, onClick: () => void, text = ''): HTMLButtonElement {
  const b = h('button', { class: text ? 'ib ab' : 'ib', type: 'button', 'aria-label': label, title: label });
  b.appendChild(icon(name, 15));
  if (text) b.appendChild(h('span', {}, text));
  b.addEventListener('click', onClick);
  return b;
}

class ReplyTldr {
  readonly host: HTMLElement;
  private readonly container: HTMLElement;
  private state: State = 'idle';
  private open = false;
  private tldr: Tldr | null = null;
  private note = '';
  private progress = '';
  private error = '';
  private text = '';
  private runId = 0;
  /** Play the reveal animation on the next render only, so a later re-render (Copied) does not replay it. */
  private fresh = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly getSettings: () => Settings,
  ) {
    const root = createInlineRoot();
    this.host = root.host;
    this.container = root.container;
    this.render();
  }

  /** Called whenever the reply finishes (again after a regenerate or edit). */
  setText(text: string): void {
    if (text === this.text) return;
    this.text = text;
    this.runId += 1; // a summary still being written belongs to the old text
    this.tldr = null;
    this.note = '';
    this.error = '';
    this.open = false;
    this.state = 'idle';
    this.render();
    void this.loadSavedOrAuto(text);
  }

  private async loadSavedOrAuto(text: string): Promise<void> {
    const id = this.runId;
    try {
      const rec = await replies.findSaved(text);
      if (id !== this.runId) return;
      if (rec?.tldr) {
        this.tldr = rec.tldr;
        this.state = 'done';
        this.render();
        return;
      }
    } catch (err) {
      warn('could not look up a saved TL;DR:', err);
    }
    const s = this.getSettings();
    if (s.tldrMode === 'auto' && (await autoRunnable(s))) void this.run();
  }

  private async run(): Promise<void> {
    const id = ++this.runId;
    const text = this.text;
    this.state = 'working';
    this.error = '';
    this.progress = 'Summarizing...';
    this.render();
    try {
      // Generate first: Chrome only starts a model download while the click is still fresh.
      const result = await generateTldr(text, this.getSettings(), (msg) => {
        if (id !== this.runId) return;
        this.progress = msg;
        this.render();
      });
      if (id !== this.runId) return;
      this.tldr = result.tldr;
      this.note = result.note;
      this.state = 'done';
      this.open = true;
      this.fresh = true;
      this.render();
      try {
        const rec = await replies.ensureRecord(this.el);
        if (rec && id === this.runId) {
          const saved = await callDb('setTldr', rec.id, result.tldr);
          if (saved) bus.emit('saved', saved);
        }
      } catch (err) {
        warn('could not save the TL;DR:', err);
        this.note = `${this.note} It could not be saved to history.`.trim();
        this.render();
      }
    } catch (err) {
      if (id !== this.runId) return;
      this.state = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      this.render();
    }
  }

  private async copy(): Promise<void> {
    if (!this.tldr) return;
    try {
      await navigator.clipboard.writeText(this.tldr.text);
      this.note = 'Copied';
    } catch {
      this.note = 'Could not copy. Select the text and copy it by hand.';
    }
    this.render();
  }

  private render(): void {
    const kids: HTMLElement[] = [];
    const done = this.state === 'done';
    const label = this.state === 'working' ? 'Summarizing' : 'TL;DR';
    const btn = h(
      'button',
      {
        class: 'tldr-btn',
        type: 'button',
        'aria-expanded': done ? String(this.open) : undefined,
        disabled: this.state === 'working',
      },
      iconSpan('spark', 'sparkles', 14),
      label,
    );
    if (done) btn.appendChild(iconSpan('chev', 'chevron', 14));
    btn.addEventListener('click', () => {
      if (done) {
        this.open = !this.open;
        this.fresh = this.open;
        this.render();
      } else if (this.state !== 'working') {
        void this.run();
      }
    });
    kids.push(btn);

    if (this.state === 'working') {
      kids.push(
        h(
          'div',
          { class: 'tldr-card', 'aria-busy': 'true' },
          h('div', { class: 'tldr-head' }, h('strong', {}, iconSpan('spark', 'sparkles', 14), 'Reading the reply')),
          h('div', { class: 'sk' }),
          h('div', { class: 'sk' }),
          h('div', { class: 'sk' }),
          h('div', { class: 'sk' }),
          h('span', { class: 'tldr-progress', role: 'status', 'aria-live': 'polite' }, this.progress),
        ),
      );
    } else if (this.state === 'error') {
      kids.push(h('div', { class: 'tldr-card' }, h('p', { class: 'tldr-error', role: 'alert' }, this.error)));
    } else if (done && this.open && this.tldr) {
      const hint = this.tldr.source === 'extractive' ? 'Key sentences pulled from the reply.' : 'AI summary. It can miss details.';
      kids.push(
        h(
          'div',
          { class: this.fresh ? 'tldr-card fresh' : 'tldr-card' },
          h(
            'div',
            { class: 'tldr-head' },
            h('strong', {}, iconSpan('spark', 'sparkles', 14), 'TL;DR'),
            h('span', { class: 'src' }, sourceLabel(this.tldr.source)),
            h('span', { class: 'grow' }),
            iconButton('copy', 'Copy summary', () => void this.copy()),
            iconButton('refresh', 'Regenerate summary', () => void this.run()),
          ),
          renderSummary(this.tldr.text),
          h('div', { class: 'tldr-foot' }, h('span', { class: 'msg' }, this.note || hint)),
        ),
      );
    }
    this.fresh = false;
    this.container.replaceChildren(h('div', { class: 'tldr' }, ...kids));
  }
}

export function mountTldr(initial: Settings): void {
  let settings = initial ?? DEFAULT_SETTINGS;
  const controllers = new Map<HTMLElement, ReplyTldr>();
  /** The latest finished text of every reply seen, so a changed threshold can be applied to them. */
  const known = new Map<HTMLElement, string>();

  const apply = (el: HTMLElement, text: string): void => {
    let c = controllers.get(el);
    if (text.length < settings.tldrMinChars) {
      if (c) {
        c.host.remove();
        controllers.delete(el);
      }
      return;
    }
    if (!c) {
      c = new ReplyTldr(el, () => settings);
      controllers.set(el, c);
    }
    mountAfterReply(el, c.host); // also puts it back if the page re-rendered the reply's parent
    c.setText(text);
  };

  bus.on('reply', ({ el, text }) => {
    known.set(el, text);
    apply(el, text);
  });
  onSettingsChanged((s) => {
    const thresholdChanged = s.tldrMinChars !== settings.tldrMinChars;
    settings = s;
    if (thresholdChanged) for (const [el, text] of known) if (el.isConnected) apply(el, text);
  });

  // Housekeeping: drop controllers whose reply left the page, and put back a host that the page's
  // own re-rendering removed. Cheap: a few property reads per reply.
  window.setInterval(() => {
    for (const el of known.keys()) if (!el.isConnected) known.delete(el);
    for (const [el, c] of controllers) {
      if (!el.isConnected) {
        c.host.remove();
        controllers.delete(el);
        known.delete(el);
      } else if (!c.host.isConnected) {
        mountAfterReply(el, c.host);
      }
    }
  }, 2000);
}
