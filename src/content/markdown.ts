// Turns a rendered reply (DOM) into readable markdown text: paragraphs, headings, lists, code
// fences, tables, quotes and the common inline marks. No claude.ai specifics: the adapter picks
// which element to convert and which parts to ignore.

const SKIP_TAGS = new Set(['BUTTON', 'SVG', 'STYLE', 'SCRIPT', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'CANVAS']);
const BLOCK_TAGS = new Set([
  'P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'PRE', 'BLOCKQUOTE', 'TABLE',
  'HR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'FIGURE', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD',
]);

export interface MarkdownOptions {
  /** Elements to leave out entirely (toolbars, feedback buttons, hidden labels). */
  ignore?: (el: Element) => boolean;
}

function skipped(el: Element, opts: MarkdownOptions): boolean {
  if (SKIP_TAGS.has(el.tagName.toUpperCase())) return true;
  if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return true;
  return opts.ignore?.(el) ?? false;
}

function wrapMark(inner: string, mark: string): string {
  const core = inner.trim();
  if (core === '') return inner;
  const lead = inner.slice(0, inner.length - inner.trimStart().length);
  const trail = inner.slice(inner.trimEnd().length);
  return `${lead}${mark}${core}${mark}${trail}`;
}

function inlineCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((s) => s.length));
  const fence = '`'.repeat(longest + 1);
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function inline(node: Node, opts: MarkdownOptions): string {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data.replace(/\s+/g, ' ');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  if (skipped(el, opts)) return '';
  const tag = el.tagName.toUpperCase();
  const children = (): string => Array.from(el.childNodes).map((c) => inline(c, opts)).join('');

  switch (tag) {
    case 'BR':
      return '\n';
    case 'CODE':
      return inlineCode(el.textContent ?? '');
    case 'STRONG':
    case 'B':
      return wrapMark(children(), '**');
    case 'EM':
    case 'I':
      return wrapMark(children(), '*');
    case 'DEL':
    case 'S':
      return wrapMark(children(), '~~');
    case 'A': {
      const text = children().trim();
      const href = el.getAttribute('href') ?? '';
      if (!/^https?:\/\//i.test(href) || text === '') return text;
      return text === href ? href : `[${text}](${href})`;
    }
    case 'IMG': {
      const alt = el.getAttribute('alt')?.trim();
      return alt ? `[image: ${alt}]` : '';
    }
    default:
      // A block nested inside inline content: keep its text, separated from its neighbours.
      return BLOCK_TAGS.has(tag) ? ` ${children()} ` : children();
  }
}

function tidyInline(s: string): string {
  return s
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/ {2,}/g, ' ')
    .trim();
}

function codeLanguage(pre: Element): string {
  const holder = pre.querySelector('code') ?? pre;
  const cls = `${holder.className} ${pre.className}`;
  const m = cls.match(/language-([\w+#.-]+)/);
  const data = holder.getAttribute('data-language') ?? pre.getAttribute('data-language');
  return m?.[1] ?? data ?? '';
}

function codeBlock(pre: Element): string {
  const text = (pre.textContent ?? '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
  let fence = '```';
  while (text.includes(fence)) fence += '`';
  return `${fence}${codeLanguage(pre)}\n${text}\n${fence}`;
}

function cellText(cell: Element, opts: MarkdownOptions): string {
  return tidyInline(
    Array.from(cell.childNodes)
      .map((c) => inline(c, opts))
      .join(''),
  )
    .replace(/\n/g, ' ')
    .replace(/\|/g, '\\|');
}

function table(el: Element, opts: MarkdownOptions): string {
  const rows = Array.from(el.querySelectorAll('tr')).map((tr) =>
    Array.from(tr.children)
      .filter((c) => /^(TD|TH)$/i.test(c.tagName))
      .map((c) => cellText(c, opts)),
  );
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]): string => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
  const [head, ...rest] = rows as [string[], ...string[][]];
  return [line(head), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...rest.map(line)].join('\n');
}

function indent(text: string, pad: string): string {
  return text
    .split('\n')
    .map((l, i) => (i === 0 || l === '' ? l : pad + l))
    .join('\n');
}

function list(el: Element, opts: MarkdownOptions): string {
  const ordered = el.tagName.toUpperCase() === 'OL';
  const start = ordered ? Number(el.getAttribute('start') ?? 1) || 1 : 1;
  const items: string[] = [];
  let n = start;
  for (const child of Array.from(el.children)) {
    if (child.tagName.toUpperCase() !== 'LI' || skipped(child, opts)) continue;
    const marker = ordered ? `${n}. ` : '- ';
    n += 1;
    const body = blocks(child, opts).join('\n');
    items.push(marker + indent(body, ' '.repeat(marker.length)));
  }
  return items.join('\n');
}

/** Block-level markdown pieces for the children of an element. */
function blocks(parent: Element, opts: MarkdownOptions): string[] {
  const out: string[] = [];
  let run = '';
  const flush = (): void => {
    const t = tidyInline(run);
    if (t !== '') out.push(t);
    run = '';
  };
  for (const node of Array.from(parent.childNodes)) {
    if (node.nodeType !== Node.ELEMENT_NODE) {
      run += inline(node, opts);
      continue;
    }
    const el = node as Element;
    if (skipped(el, opts)) continue;
    const tag = el.tagName.toUpperCase();
    if (!BLOCK_TAGS.has(tag)) {
      run += inline(el, opts);
      continue;
    }
    flush();
    if (/^H[1-6]$/.test(tag)) {
      const t = tidyInline(inline(el, opts));
      if (t !== '') out.push(`${'#'.repeat(Number(tag[1]))} ${t}`);
    } else if (tag === 'UL' || tag === 'OL') {
      const t = list(el, opts);
      if (t !== '') out.push(t);
    } else if (tag === 'PRE') {
      out.push(codeBlock(el));
    } else if (tag === 'BLOCKQUOTE') {
      const inner = blocks(el, opts).join('\n\n');
      if (inner !== '') out.push(inner.split('\n').map((l) => (l === '' ? '>' : `> ${l}`)).join('\n'));
    } else if (tag === 'TABLE') {
      const t = table(el, opts);
      if (t !== '') out.push(t);
    } else if (tag === 'HR') {
      out.push('---');
    } else if (tag === 'P' || tag === 'LI' || tag === 'DT' || tag === 'DD' || tag === 'SUMMARY') {
      // A paragraph is one block, but it may hold a nested list or code block.
      const inner = blocks(el, opts);
      if (inner.length > 0) out.push(inner.join(tag === 'LI' ? '\n' : '\n\n'));
    } else {
      out.push(...blocks(el, opts)); // generic container: its children are the blocks
    }
  }
  flush();
  return out;
}

export function htmlToMarkdown(root: Element, opts: MarkdownOptions = {}): string {
  return blocks(root, opts)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
