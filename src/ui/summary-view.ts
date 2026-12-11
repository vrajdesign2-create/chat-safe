// Draws a summary (small markdown subset: bullets and **bold**) with DOM nodes, never as HTML.
import { h } from './root';

function withBold(text: string): (Node | string)[] {
  const out: (Node | string)[] = [];
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  for (const p of parts) {
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4) out.push(h('strong', {}, p.slice(2, -2)));
    else if (p !== '') out.push(p);
  }
  return out;
}

export function renderSummary(text: string): HTMLElement {
  const wrap = h('div', { class: 'tldr-body' });
  let list: HTMLElement | null = null;
  let n = 0;
  // The reveal animation delays each line by its index. Set through CSSOM, which page CSP allows.
  const stagger = (el: HTMLElement): HTMLElement => {
    el.style.setProperty('--i', String(Math.min(n++, 14)));
    return el;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (line.trim() === '') {
      list = null;
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (!list) {
        list = h('ul');
        wrap.appendChild(list);
      }
      list.appendChild(stagger(h('li', {}, ...withBold(bullet[1] ?? ''))));
    } else {
      list = null;
      // A short line ending in a colon ("Action items:") is a heading for what follows.
      const isLabel = line.length <= 40 && /:\s*$/.test(line);
      wrap.appendChild(stagger(h('p', isLabel ? { class: 'label' } : {}, ...withBold(isLabel ? line.replace(/:\s*$/, '') : line))));
    }
  }
  return wrap;
}
