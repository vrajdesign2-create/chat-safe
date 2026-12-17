// The ONLY file that knows claude.ai's DOM.
//
// Selectors below are best-effort candidates tried in order, newest guess first. They have NOT
// been verified against the live site yet. If something breaks after a claude.ai update, open
// DevTools on claude.ai and look for "[ChatSafe] adapter: could not find ..." warnings and the
// "[ChatSafe] ready" log, which show what was found. Then edit the lists in this file.
// Nothing else in the extension should touch claude.ai markup.
import { log, warn } from '../shared/util';
import { htmlToMarkdown } from './markdown';

export interface ConversationInfo {
  convId: string;
  convUrl: string;
  convTitle: string;
}

const COMPOSER_SELECTORS = [
  '[data-testid="chat-input"]',
  'div.ProseMirror[contenteditable="true"]',
  'fieldset div[contenteditable="true"][role="textbox"]',
  'div[contenteditable="true"][role="textbox"]',
];

const SEND_BUTTON_SELECTORS = [
  'button[aria-label="Send message"]',
  'button[aria-label^="Send"]',
  '[data-testid="send-button"]',
];

const FILE_INPUT_SELECTORS = ['input[type="file"]'];

const warned = new Set<string>();

/** Logs once per name so a missing selector does not flood the console. */
function warnOnce(name: string, tried: string[]): void {
  if (warned.has(name)) return;
  warned.add(name);
  warn(`adapter: could not find ${name}. Tried:`, tried);
}

function firstMatch<T extends Element>(name: string, selectors: string[]): T | null {
  for (const sel of selectors) {
    const el = document.querySelector<T>(sel);
    if (el) return el;
  }
  warnOnce(name, selectors);
  return null;
}

// ---- finding things ----

export function findComposer(): HTMLElement | null {
  const el = firstMatch<HTMLElement>('composer', COMPOSER_SELECTORS);
  // A chat-input wrapper may contain the real editable element.
  if (el && el.getAttribute('contenteditable') !== 'true' && !isTextControl(el)) {
    return el.querySelector<HTMLElement>('[contenteditable="true"]') ?? el;
  }
  return el;
}

/** The visible box around the composer, used to position small UI next to it. */
export function findComposerBox(composer: HTMLElement): HTMLElement {
  return composer.closest<HTMLElement>('fieldset') ?? composer;
}

/**
 * True when the page shows an open pop-up list for the composer, such as the "/" skill or command
 * picker. Enter then belongs to that list (to pick an item), not to a send.
 */
export function isPagePopupOpen(composer: HTMLElement | null): boolean {
  if (composer?.getAttribute('aria-expanded') === 'true') return true;
  if (composer?.closest('[role="combobox"][aria-expanded="true"]')) return true;
  const popups = document.querySelectorAll<HTMLElement>(
    '[role="listbox"], [role="menu"], [role="option"]',
  );
  return Array.from(popups).some(
    (el) => !el.closest('[data-chatsafe]') && el.getClientRects().length > 0,
  );
}

export function findSendButton(): HTMLButtonElement | null {
  return firstMatch<HTMLButtonElement>('send button', SEND_BUTTON_SELECTORS);
}

/** True when a click/keyboard event target is the page's Send button (or inside it). */
export function isSendButtonTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(SEND_BUTTON_SELECTORS.join(',')) !== null;
}

export function findFileInputs(): HTMLInputElement[] {
  const found = FILE_INPUT_SELECTORS.flatMap((sel) => Array.from(document.querySelectorAll<HTMLInputElement>(sel)));
  if (found.length === 0) warnOnce('file input', FILE_INPUT_SELECTORS);
  return found;
}

/**
 * Elements that show one attached file in the composer (the little file or image cards).
 * Unverified guesses: if none match, listComposerAttachmentNames() returns an empty list, which
 * capture treats as "unknown" until it has seen a chip at least once.
 */
const ATTACHMENT_CHIP_SELECTORS = [
  '[data-testid="file-thumbnail"]',
  '[data-testid="attachment"]',
  '[data-testid^="file-thumbnail"]',
  '[data-testid^="attachment-"]',
];

const DIALOG_SELECTOR = '[role="dialog"], [aria-modal="true"]';

/** Drops and file pickers inside dialogs (project knowledge, settings) are not chat attachments. */
export function insideDialog(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(DIALOG_SELECTOR) !== null;
}

export function isComposerFileInput(input: HTMLInputElement): boolean {
  return !insideDialog(input);
}

function chipName(chip: Element): string {
  const candidates = [
    chip.getAttribute('aria-label'),
    chip.querySelector('img')?.getAttribute('alt'),
    chip.getAttribute('title'),
    chip.textContent,
  ];
  return (candidates.find((c) => c && c.trim() !== '') ?? '').trim();
}

/**
 * One entry per file shown in the composer, in page order, with its visible name ('' when a card
 * shows no name, as image previews often do). Nested matches count once.
 */
export function listComposerAttachmentNames(): string[] {
  const composer = findComposer();
  const root: ParentNode = composer ? findComposerBox(composer) : document;
  const all = Array.from(root.querySelectorAll(ATTACHMENT_CHIP_SELECTORS.join(',')));
  const outermost = all.filter((el) => !all.some((other) => other !== el && other.contains(el)));
  return outermost.map(chipName);
}

/** The composer box (fieldset), watched for cards being added or removed. */
export function getAttachmentWatchRoot(): HTMLElement | null {
  const composer = findComposer();
  return composer ? findComposerBox(composer) : null;
}

/** Conversation id from the URL, or "new" when the chat has not been sent yet. */
export function getConversation(): ConversationInfo {
  const match = location.pathname.match(/^\/chat\/([0-9a-fA-F-]{8,})/);
  const title = document.title.replace(/\s*[-|]\s*Claude\s*$/i, '').trim();
  return {
    convId: match?.[1] ?? 'new',
    convUrl: location.href,
    convTitle: !title || /^claude$/i.test(title) ? 'Untitled chat' : title,
  };
}

// ---- reading the composer ----

function isTextControl(el: Element): el is HTMLTextAreaElement | HTMLInputElement {
  return el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
}

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'PRE', 'LI', 'UL', 'OL', 'BLOCKQUOTE', 'TABLE', 'TR',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
]);

function isBlock(node: Node): node is HTMLElement {
  return node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((node as HTMLElement).tagName);
}

function hasBlockChild(el: Element): boolean {
  for (const child of Array.from(el.children)) if (BLOCK_TAGS.has(child.tagName)) return true;
  return false;
}

/** A <br> that only keeps an otherwise empty line open, as editors add at the end of a block. */
function isPlaceholderBr(br: Element): boolean {
  return br.classList.contains('ProseMirror-trailingBreak') || br === br.parentNode?.lastChild;
}

function inlineText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node as Text).data;
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as Element;
  if (el.tagName === 'BR') return isPlaceholderBr(el) ? '' : '\n';
  let out = '';
  for (const child of Array.from(el.childNodes)) out += inlineText(child);
  return out;
}

function collectLines(container: Element, out: string[]): void {
  const mixed = hasBlockChild(container);
  let inline = '';
  let hasInline = false;
  let listIndex = 0;
  const flush = (): void => {
    if (hasInline) out.push(inline);
    inline = '';
    hasInline = false;
  };

  for (const child of Array.from(container.childNodes)) {
    if (isBlock(child)) {
      flush();
      if (hasBlockChild(child)) {
        collectLines(child, out);
      } else {
        let line = inlineText(child);
        if (child.tagName === 'LI') {
          listIndex += 1;
          line = (container.tagName === 'OL' ? `${listIndex}. ` : '- ') + line;
        }
        out.push(line);
      }
    } else {
      // Ignore formatting whitespace between blocks, but keep real text and spaces.
      if (mixed && child.nodeType === Node.TEXT_NODE && /^\s*$/.test((child as Text).data)) continue;
      inline += inlineText(child);
      hasInline = true;
    }
  }
  flush();
}

/**
 * Plain text of the composer. Each paragraph is a line, <br> (Shift+Enter) is a line break, and
 * empty paragraphs stay as blank lines. User whitespace is never trimmed.
 */
export function readComposerText(el: HTMLElement): string {
  if (isTextControl(el)) return el.value;
  const lines: string[] = [];
  collectLines(el, lines);
  return lines.join('\n');
}

// ---- writing to the composer ----

function placeCaretAtEnd(el: HTMLElement): void {
  if (isTextControl(el)) {
    el.setSelectionRange(el.value.length, el.value.length);
    return;
  }
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * Adds text at the end of the composer, never replacing what is there (a blank line separates
 * it from existing text). Tries execCommand first, then a synthetic paste. Returns false when
 * neither visibly changed the composer, so the caller can fall back to copying.
 */
export function insertTextIntoComposer(text: string): boolean {
  const el = findComposer();
  if (!el) return false;
  el.focus();
  placeCaretAtEnd(el);

  const before = readComposerText(el);
  const payload = before.trim() === '' ? text : `\n\n${text}`;

  try {
    if (document.execCommand('insertText', false, payload) && readComposerText(el) !== before) return true;
  } catch (err) {
    warn('adapter: execCommand insertText failed', err);
  }

  try {
    const data = new DataTransfer();
    data.setData('text/plain', payload);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    if (event.defaultPrevented || readComposerText(el) !== before) return true;
  } catch (err) {
    warn('adapter: synthetic paste failed', err);
  }

  warn('adapter: could not insert text into the composer');
  return false;
}

export type AttachResult =
  /** The files showed up in the composer. */
  | 'attached'
  /** The page accepted the event, but we cannot see the composer cards to confirm. */
  | 'unverified'
  /** Neither route worked. The caller should offer downloads. */
  | 'failed';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

/** The area around the composer where attached files show up (cards can sit above the text box). */
function attachmentRegion(): HTMLElement | null {
  const composer = findComposer();
  if (!composer) return null;
  const box = findComposerBox(composer);
  const parent = box.parentElement;
  return parent && parent !== document.body && parent !== document.documentElement ? parent : box;
}

interface Probe {
  chips: number;
  /** Image or video previews inside the region. */
  media: number;
  nodes: number;
  text: string;
}

function probe(): Probe {
  const region = attachmentRegion();
  const chips = listComposerAttachmentNames().length;
  if (!region) return { chips, media: 0, nodes: 0, text: '' };
  return {
    chips,
    media: region.querySelectorAll('img[src^="blob:"], img[src^="data:"], video').length,
    nodes: region.querySelectorAll('*').length,
    text: region.textContent ?? '',
  };
}

/**
 * Did the page take the files? Several independent signals, because claude.ai's card markup is
 * not known for certain: a new card, every file name now visible, a new image preview, or simply
 * several new elements in the area (a card is many elements, typed text is few).
 */
function filesAppeared(before: Probe, after: Probe, files: File[]): boolean {
  if (after.chips >= before.chips + files.length) return true;
  if (files.every((f) => f.name !== '' && after.text.includes(f.name) && !before.text.includes(f.name))) return true;
  if (files.some((f) => f.type.startsWith('image/') || f.type.startsWith('video/')) && after.media > before.media) return true;
  return after.nodes >= before.nodes + 3;
}

async function waitForFiles(before: Probe, files: File[], ms = 1800): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await sleep(150);
    if (filesAppeared(before, probe(), files)) return true;
  }
  return false;
}

/** Whether a file input would accept this file, going by its accept list (empty means anything). */
function inputAccepts(input: HTMLInputElement, file: File): boolean {
  const accept = input.accept.trim();
  if (accept === '') return true;
  const ext = file.name.includes('.') ? `.${(file.name.split('.').pop() ?? '').toLowerCase()}` : '';
  return accept.split(',').some((raw) => {
    const t = raw.trim().toLowerCase();
    if (t === '') return false;
    if (t.startsWith('.')) return t === ext;
    if (t.endsWith('/*')) return file.type.toLowerCase().startsWith(t.slice(0, -1));
    return t === file.type.toLowerCase();
  });
}

/** File inputs that belong to the composer, most likely first. */
function composerFileInputs(files: File[]): HTMLInputElement[] {
  const inputs = findFileInputs().filter((i) => isComposerFileInput(i) && !i.disabled);
  const score = (i: HTMLInputElement): number => {
    let n = 0;
    if (files.every((f) => inputAccepts(i, f))) n += 4;
    if (i.multiple || files.length === 1) n += 2;
    if (/file|upload|attach/i.test(i.getAttribute('data-testid') ?? '')) n += 1;
    return n;
  };
  return inputs.sort((x, y) => score(y) - score(x)).slice(0, 3);
}

type Route = 'file input' | 'paste' | 'drop';

function runRoute(route: Route, composer: HTMLElement, data: DataTransfer, input?: HTMLInputElement): boolean {
  try {
    if (route === 'file input' && input) {
      input.files = data.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (route === 'paste') {
      composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      return true;
    }
    const target = findComposerBox(composer);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    }
    return true;
  } catch (err) {
    warn(`adapter: re-attach by ${route} threw`, err);
    return false;
  }
}

/**
 * Puts files back into the composer. Tries, in order: the page's own file input (what the attach
 * button uses), a paste carrying the files, then a drop. After each, it waits to see whether
 * something really appeared, and moves on if not, so one route the page ignores does not end the
 * attempt. Returns "failed" only when none of them showed a result, and then the caller offers
 * downloads. chipsReadable is kept for callers but no longer needed to decide.
 */
export async function attachFiles(files: File[], _chipsReadable = false): Promise<AttachResult> {
  const composer = findComposer();
  if (!composer || files.length === 0) return 'failed';
  composer.focus();
  await sleep(250); // let the editor finish rendering any text that was just inserted
  const before = probe();
  // A fresh DataTransfer for every route: pages clear a file input after reading it, and that can
  // empty a list shared with it.
  const makeData = (): DataTransfer => {
    const data = new DataTransfer();
    for (const f of files) data.items.add(f);
    return data;
  };

  const attempts: { route: Route; input?: HTMLInputElement }[] = [
    ...composerFileInputs(files).map((input) => ({ route: 'file input' as const, input })),
    { route: 'paste' },
    { route: 'drop' },
  ];
  for (const { route, input } of attempts) {
    if (!runRoute(route, composer, makeData(), input)) continue;
    if (await waitForFiles(before, files)) {
      log(`re-attach: ${files.length} file(s) accepted by ${route}`);
      return 'attached';
    }
    log(`re-attach: nothing appeared after ${route}${input ? ` (accept="${input.accept}")` : ''}, trying the next way`);
  }
  warn('adapter: the page did not take the files by input, paste or drop');
  return 'failed';
}

/** Inserts a line break at the caret, like Shift+Enter would. Used by the "swap" send mode. */
export function insertLineBreak(): boolean {
  const el = findComposer();
  if (!el) return false;
  el.focus();
  try {
    return isTextControl(el)
      ? document.execCommand('insertText', false, '\n')
      : document.execCommand('insertLineBreak');
  } catch (err) {
    warn('adapter: could not insert a line break', err);
    return false;
  }
}

// ---- sending ----

let programmaticSend = false;

/** True while triggerSend() is dispatching, so ChatSafe's own listeners let the event through. */
export function isProgrammaticSend(): boolean {
  return programmaticSend;
}

/**
 * Sends the current composer content. Clicks the page's Send button when it is present and
 * enabled. Only when there is no usable button does it fall back to a synthetic Enter keydown,
 * which the page's own handler treats as a send. It never retries after a click, because a slow
 * page could then send the message twice.
 */
export function triggerSend(): 'button' | 'enter' | 'failed' {
  programmaticSend = true;
  try {
    const button = findSendButton();
    if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') {
      // dispatchEvent, not button.click(): click() does nothing while another click() on the same
      // button is still being dispatched ("click in progress"), which would swallow the send.
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window }));
      return 'button';
    }
    const composer = findComposer();
    if (!composer) return 'failed';
    composer.focus();
    composer.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    return 'enter';
  } finally {
    programmaticSend = false;
  }
}

// ---- Claude's replies ----

/**
 * One element per assistant message. Unverified guesses, newest first. Nested matches count once
 * (the outermost wins), so it does not matter if a wrapper and an inner block both match.
 */
const REPLY_SELECTORS = [
  '[data-testid="assistant-message"]',
  '.font-claude-response',
  '.font-claude-message',
  'div[data-is-streaming]',
];

/** Present while a reply is still being written. Any one of them means "streaming". */
const STREAMING_SELECTORS = [
  '[data-is-streaming="true"]',
  'button[aria-label="Stop response"]',
  'button[aria-label^="Stop"]',
];

/** Parts of a reply that are interface, not content (toolbars, feedback buttons). */
const REPLY_NOISE_SELECTORS = [
  '[role="toolbar"]',
  '[data-testid="action-bar"]',
  '[data-chatsafe]',
  // Screen-reader-only labels such as "Claude responded:", which are not part of the message.
  '.sr-only',
  '[class*="sr-only"]',
  '.visually-hidden',
];

/** A leading screen-reader label that slipped through, whatever markup it was in. */
const LEADING_LABEL = /^\s*(?:#{1,6}\s*)?(?:\*\*)?Claude responded:?(?:\*\*)?[ \t]*\n*/i;

export function listReplyElements(): HTMLElement[] {
  const all = REPLY_SELECTORS.flatMap((sel) => Array.from(document.querySelectorAll<HTMLElement>(sel)));
  const unique = Array.from(new Set(all));
  if (unique.length === 0) return [];
  const outermost = unique.filter((el) => !unique.some((other) => other !== el && other.contains(el)));
  // Document order, so "the last reply" means the newest one.
  return outermost.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** True while this reply is still being written. */
export function isReplyStreaming(el: HTMLElement, isLast: boolean): boolean {
  if (el.matches('[data-is-streaming="true"]') || el.querySelector('[data-is-streaming="true"]')) return true;
  // The Stop button belongs to the page, not to one reply: it means the newest reply is streaming.
  return isLast && STREAMING_SELECTORS.slice(1).some((sel) => document.querySelector(sel) !== null);
}

/** The reply as readable markdown, without toolbars and buttons. */
export function readReplyText(el: HTMLElement): string {
  const text = htmlToMarkdown(el, {
    ignore: (n) => REPLY_NOISE_SELECTORS.some((sel) => n.matches(sel)),
  });
  return text.replace(LEADING_LABEL, '');
}

/** Puts a host element (our TL;DR button and card) right after a reply, without touching the reply. */
export function mountAfterReply(reply: HTMLElement, host: HTMLElement): void {
  if (reply.nextElementSibling === host) return;
  host.setAttribute('data-chatsafe', 'tldr');
  reply.insertAdjacentElement('afterend', host);
}

// ---- theme ----

function parseRgb(css: string): [number, number, number, number] | null {
  const m = css.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

/** Follows claude.ai's own theme (which can differ from the OS setting). */
export function isDarkMode(): boolean {
  const root = document.documentElement;
  const attr = `${root.getAttribute('data-theme') ?? ''} ${root.getAttribute('data-mode') ?? ''}`.toLowerCase();
  if (attr.includes('dark')) return true;
  if (attr.includes('light')) return false;
  if (root.classList.contains('dark')) return true;
  if (root.classList.contains('light')) return false;

  const bg = parseRgb(getComputedStyle(document.body ?? root).backgroundColor);
  if (bg && bg[3] > 0.5) {
    return (0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]) / 255 < 0.5;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Calls cb when the page theme may have changed. */
export function onThemeChange(cb: () => void): void {
  const observer = new MutationObserver(cb);
  const opts = { attributes: true, attributeFilter: ['class', 'data-theme', 'data-mode', 'style'] };
  observer.observe(document.documentElement, opts);
  if (document.body) observer.observe(document.body, opts);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', cb);
}

// ---- diagnostics ----

export interface Diagnosis {
  composer: boolean;
  sendButton: boolean;
  fileInputs: number;
  replies: number;
  conversation: ConversationInfo;
}

/** Reports what the adapter can currently find. Read-only. */
export function diagnose(): Diagnosis {
  return {
    composer: findComposer() !== null,
    sendButton: findSendButton() !== null,
    fileInputs: findFileInputs().length,
    replies: listReplyElements().length,
    conversation: getConversation(),
  };
}
