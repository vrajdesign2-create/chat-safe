// The in-page history panel: tabs, search, filters, per-item actions, paging, drag-to-move button.
import { attachFiles, getConversation, insertTextIntoComposer } from '../content/adapter';
import { downloadFile, formatSize } from '../content/attachments';
import { bus } from '../content/bus';
import { capture } from '../content/capture';
import type { ListQuery } from '../shared/db';
import { callDb, getAttachmentFile } from '../shared/messaging';
import { getSettings, onSettingsChanged, updateSettings } from '../shared/settings';
import { notifyChange, onRemoteChange } from '../shared/sync';
import type { AttachmentMeta, MessageRecord, Version } from '../shared/types';
import { icon, type IconName } from './icons';
import { h, type UiRoot } from './root';
import { renderSummary } from './summary-view';
import { sourceLabel } from '../content/tldr';

const PAGE_SIZE = 50;
const PREVIEW_CHARS = 600;
const REFRESH_THROTTLE_MS = 1500;
const DELETE_CONFIRM_MS = 5000;

type Tab = 'all' | 'draft' | 'sent' | 'reply' | 'pinned';
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'draft', label: 'Drafts' },
  { id: 'sent', label: 'Sent' },
  { id: 'reply', label: 'Replies' },
  { id: 'pinned', label: 'Pinned' },
];
const SEARCH_DEBOUNCE_MS = 200;
const FAB_KEY = 'fabPos';
const FAB_SIZE = 44;
const DRAG_THRESHOLD_PX = 5;

const STATUS_LABEL: Record<MessageRecord['status'], string> = { draft: 'Draft', sent: 'Sent', reply: 'Reply' };

function formatWhen(ts: number): string {
  const d = new Date(ts);
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (new Date().toDateString() === d.toDateString()) return `Today ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} ${time}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for pages where the async clipboard API is blocked.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

function safeHref(url: string): string | undefined {
  return url.startsWith('https://claude.ai/') ? url : undefined;
}

function groupLabel(ts: number): string {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const dayMs = 86_400_000;
  const age = startOfToday.getTime() - ts;
  if (ts >= startOfToday.getTime()) return 'Today';
  if (age <= dayMs) return 'Yesterday';
  if (age <= 7 * dayMs) return 'Previous 7 days';
  return new Date(ts).toLocaleDateString([], { month: 'long', year: 'numeric' });
}

/** A span holding an icon, so CSS can color and rotate it. */
function iconSpan(cls: string, name: IconName, size = 14): HTMLElement {
  const span = h('span', { class: cls });
  span.appendChild(icon(name, size));
  return span;
}

export function mountPanel(root: UiRoot): void {
  const fab = h('button', {
    class: 'fab',
    type: 'button',
    'aria-label': 'Open ChatSafe history',
    'aria-expanded': 'false',
    title: 'ChatSafe history (Alt+Shift+H)',
  });
  fab.appendChild(icon('shield', 20, 2.1));

  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close history', title: 'Close (Esc)' });
  closeBtn.appendChild(icon('x', 17));
  const stateText = document.createTextNode('Saving');
  const pauseBtn = h('button', { class: 'state', type: 'button' }, h('span', { class: 'sdot', 'aria-hidden': 'true' }), stateText);
  const tabBtns = TABS.map((t) =>
    h('button', { class: 'tab', type: 'button', role: 'tab', 'data-tab': t.id, 'aria-selected': 'false', tabindex: '-1' }, t.label),
  );
  const thumb = h('span', { class: 'seg-thumb', 'aria-hidden': 'true' });
  const tabBar = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Message type' }, thumb, ...tabBtns);
  const searchInput = h('input', {
    class: 'search',
    type: 'search',
    placeholder: 'Search saved messages',
    'aria-label': 'Search saved messages',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const filterBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Filters', title: 'Filters', 'aria-expanded': 'false' });
  const filterBadge = h('span', { class: 'badge', hidden: true });
  filterBtn.append(icon('sliders', 16), filterBadge);
  const thisChatBtn = h('button', { class: 'chipbtn', type: 'button', 'aria-pressed': 'false' }, 'This chat only');
  const fromInput = h('input', { class: 'date', type: 'date', 'aria-label': 'From date' });
  const toInput = h('input', { class: 'date', type: 'date', 'aria-label': 'To date' });
  const clearBtn = h('button', { class: 'btn link', type: 'button', hidden: true }, 'Clear all');
  const filtersRow = h('div', { class: 'filters', hidden: true }, thisChatBtn, h('span', { class: 'dates' }, fromInput, 'to', toInput), clearBtn);
  const toolbar = h(
    'div',
    { class: 'toolbar' },
    h('div', { class: 'searchrow' }, h('div', { class: 'field' }, icon('search', 15), searchInput), filterBtn),
    filtersRow,
  );
  const list = h('ul', { class: 'list', 'aria-label': 'Saved messages' });
  const moreBtn = h('button', { class: 'more', type: 'button', hidden: true }, 'Load more');
  const toast = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
  const panel = h(
    'aside',
    { class: 'panel', role: 'dialog', 'aria-label': 'ChatSafe history', hidden: true },
    h('header', {}, h('div', { class: 'brand' }, iconSpan('mark', 'shield', 15), h('h2', {}, 'ChatSafe')), pauseBtn, closeBtn),
    tabBar,
    toolbar,
    list,
    moreBtn,
    toast,
  );
  root.container.append(fab, panel);

  /** An icon button. With text it becomes a labelled action; the label is always in aria-label and the tooltip. */
  const iconButton = (name: IconName, label: string, onClick: () => void, cls = 'ib', text = ''): HTMLButtonElement => {
    const b = h('button', { class: cls, type: 'button', 'aria-label': label, title: label });
    b.appendChild(icon(name, 15));
    if (text) b.appendChild(h('span', {}, text));
    b.addEventListener('click', onClick);
    return b;
  };

  let items: MessageRecord[] = [];
  const metas = new Map<string, AttachmentMeta>();
  /** Messages whose files could not be put back into the composer automatically. */
  const attachFailed = new Set<string>();
  let tab: Tab = 'all';
  let search = '';
  let thisChatOnly = false;
  let fromDate = '';
  let toDate = '';
  let excluded = new Set<string>();
  let loadSeq = 0;
  let searchTimer = 0;
  let nextBefore: number | null = null;
  let loading = false;
  let loadError = '';
  let open = false;
  let filtersOpen = false;
  const openTldr = new Set<string>();
  let pulseAt = 0;
  const showVersions = new Set<string>();
  const fullText = new Set<string>();
  let confirmDeleteId: string | null = null;
  let confirmTimer = 0;
  let toastTimer = 0;
  let refreshTimer = 0;
  let lastRefresh = 0;

  const say = (text: string): void => {
    toast.textContent = text;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast.textContent = ''), 4000);
  };

  // ---- data ----

  function filtersActive(): boolean {
    return search.trim() !== '' || thisChatOnly || fromDate !== '' || toDate !== '';
  }

  function currentQuery(limit: number, before?: number): ListQuery {
    const q: ListQuery = { limit };
    if (tab === 'pinned') q.pinnedOnly = true;
    else if (tab !== 'all') q.status = tab;
    if (search.trim() !== '') q.search = search.trim();
    if (thisChatOnly) q.convId = getConversation().convId;
    if (fromDate) q.from = new Date(`${fromDate}T00:00:00`).getTime();
    if (toDate) q.to = new Date(`${toDate}T23:59:59.999`).getTime();
    if (before !== undefined) q.before = before;
    return q;
  }

  async function load(append: boolean): Promise<void> {
    if (append && loading) return;
    const seq = ++loadSeq; // a newer query (typing, a tab click) makes older answers stale
    loading = true;
    loadError = '';
    render();
    try {
      if (append && nextBefore !== null) {
        const res = await callDb('listMessages', currentQuery(PAGE_SIZE, nextBefore));
        if (seq !== loadSeq) return;
        items = items.concat(res.items);
        nextBefore = res.nextBefore;
      } else {
        // Reload everything shown so far, so a refresh does not collapse loaded pages.
        const res = await callDb('listMessages', currentQuery(Math.max(PAGE_SIZE, items.length)));
        if (seq !== loadSeq) return;
        items = res.items;
        nextBefore = res.nextBefore;
      }
      await loadMetas();
      if (seq !== loadSeq) return;
      lastRefresh = Date.now();
    } catch (err) {
      if (seq !== loadSeq) return;
      loadError = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === loadSeq) {
        loading = false;
        render();
      }
    }
  }

  /** A different tab, search or filter: start again from the newest match. */
  function requery(): void {
    items = [];
    nextBefore = null;
    void load(false);
  }

  /** File details (never the bytes) for everything shown. */
  async function loadMetas(): Promise<void> {
    const ids = items.flatMap((m) => m.attachmentIds);
    metas.clear();
    if (ids.length === 0) return;
    for (const meta of await callDb('getAttachmentMetas', ids)) metas.set(meta.id, meta);
  }

  function filesOf(m: MessageRecord): AttachmentMeta[] {
    return m.attachmentIds.map((id) => metas.get(id)).filter((a): a is AttachmentMeta => !!a);
  }

  const canDownload = (a: AttachmentMeta): boolean => a.hasBlob && !a.referenceOnly && a.purged === null;

  async function download(a: AttachmentMeta): Promise<void> {
    try {
      const file = await getAttachmentFile(a.id);
      if (!file) {
        say('That file is no longer stored.');
        return;
      }
      downloadFile(file, a.name);
    } catch (err) {
      say(`Could not download: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function downloadAll(files: AttachmentMeta[]): Promise<void> {
    let n = 0;
    for (const a of files.filter(canDownload)) {
      await download(a);
      n += 1;
      await new Promise((r) => window.setTimeout(r, 350)); // browsers drop downloads fired in the same tick
    }
    if (n > 0) say(`Downloading ${n} file${n === 1 ? '' : 's'}`);
  }

  async function remove(id: string): Promise<void> {
    try {
      await callDb('deleteMessage', id);
      bus.emit('deleted', id);
      items = items.filter((m) => m.id !== id);
      showVersions.delete(id);
      say('Deleted');
    } catch (err) {
      say(`Could not delete: ${err instanceof Error ? err.message : String(err)}`);
    }
    confirmDeleteId = null;
    render();
  }

  async function togglePin(m: MessageRecord): Promise<void> {
    try {
      const updated = await callDb('setPinned', m.id, !m.pinned);
      if (!updated) {
        say('That message no longer exists.');
        return;
      }
      if (tab === 'pinned' && !updated.pinned) items = items.filter((x) => x.id !== m.id);
      else items = items.map((x) => (x.id === m.id ? updated : x));
      notifyChange('changed');
      say(updated.pinned ? 'Pinned. It is kept when old data is cleaned up.' : 'Unpinned');
    } catch (err) {
      say(`Could not change the pin: ${err instanceof Error ? err.message : String(err)}`);
    }
    render();
  }

  /** Pauses or resumes saving for one chat (the chat id goes in the settings exclude list). */
  async function togglePause(convId: string): Promise<void> {
    if (convId === 'new') {
      say('Send a first message in this chat before pausing it.');
      return;
    }
    try {
      const current = (await getSettings()).excludedConvIds;
      const paused = current.includes(convId);
      const next = paused ? current.filter((id) => id !== convId) : [...current, convId];
      await updateSettings({ excludedConvIds: next });
      excluded = new Set(next);
      if (getConversation().convId === convId) bus.emit('status', paused ? { kind: 'idle' } : { kind: 'paused' });
      say(paused ? 'Saving resumed for that chat.' : 'Saving paused for that chat. Existing messages are kept.');
    } catch (err) {
      say(`Could not change this: ${err instanceof Error ? err.message : String(err)}`);
    }
    render();
  }

  async function copy(text: string): Promise<void> {
    say((await copyText(text)) ? 'Copied' : 'Could not copy');
  }

  async function reinsert(text: string): Promise<void> {
    if (insertTextIntoComposer(text)) {
      say('Added to the composer');
    } else {
      const copied = await copyText(text);
      say(copied ? 'Could not insert automatically. The text was copied instead.' : 'Could not insert or copy. Select the text and copy it by hand.');
    }
  }

  /** Puts a message back: its text, then its files. Falls back to copy and download. */
  async function reinsertMessage(m: MessageRecord): Promise<void> {
    const files = filesOf(m);
    const storable = files.filter(canDownload);
    const refs = files.filter((a) => a.referenceOnly);
    if (m.text.trim() !== '') await reinsert(m.text);
    attachFailed.delete(m.id);
    if (storable.length > 0) {
      const loaded: File[] = [];
      for (const a of storable) {
        const f = await getAttachmentFile(a.id).catch(() => null);
        if (f) loaded.push(f);
      }
      const result = loaded.length > 0 ? await attachFiles(loaded, capture.chipsReadable) : 'failed';
      if (result === 'attached') say(`Added to the composer, with ${loaded.length} file${loaded.length === 1 ? '' : 's'}`);
      else if (result === 'unverified') say('Files were handed to the page. Check that they appear in the composer.');
      else {
        attachFailed.add(m.id);
        const hasVideo = loaded.some((f) => f.type.startsWith('video/'));
        say(
          hasVideo
            ? 'Could not re-attach. claude.ai may not accept video files. Download them instead.'
            : 'Could not re-attach the files automatically. Download them instead.',
        );
      }
    } else if (refs.length > 0) {
      say('The files came from Drive or a project. Add them again from there.');
    }
    render();
  }

  function filesEl(files: AttachmentMeta[]): HTMLElement {
    const ul = h('ul', { class: 'files', 'aria-label': 'Attached files' });
    for (const a of files) {
      let note = '';
      if (a.referenceOnly) note = 'From Drive or a project. ChatSafe has no copy.';
      else if (a.purged === 'age') note = 'Removed to free space (older than the retention period)';
      else if (a.purged === 'size') note = 'File not kept: over the attachment storage cap';
      else if (!a.hasBlob) note = 'Not stored';
      else if (a.removedBeforeSend) note = 'Removed before sending';
      const gone = a.purged !== null || a.referenceOnly || !a.hasBlob;

      let visual: HTMLElement;
      if (a.thumb && a.thumb.startsWith('data:image/')) {
        const img = h('img', { class: 'thumb', alt: '', src: a.thumb });
        img.addEventListener('error', () => img.replaceWith(h('span', { class: 'glyph', 'aria-hidden': 'true' }, 'img')));
        visual = img;
      } else {
        const ext = a.name.includes('.') ? (a.name.split('.').pop() ?? '').slice(0, 4) : 'file';
        visual = h('span', { class: 'glyph', 'aria-hidden': 'true' }, ext || 'file');
      }
      const info = h(
        'span',
        { class: 'info' },
        h('span', { class: 'fname', title: a.name }, a.name),
        h('span', { class: 'fnote' }, note ? `${a.size > 0 ? `${formatSize(a.size)}. ` : ''}${note}` : formatSize(a.size)),
      );
      const row = h('li', { class: `file${gone ? ' gone' : ''}` }, visual, info);
      if (canDownload(a)) row.appendChild(iconButton('download', `Download ${a.name}`, () => void download(a)));
      ul.appendChild(row);
    }
    return ul;
  }

  // ---- rendering ----

  function versionRow(v: Version): HTMLElement {
    const preview = v.text.length > 300 ? `${v.text.slice(0, 300)}...` : v.text;
    return h(
      'li',
      { class: 'version' },
      h('div', { class: 'vmeta' }, `${formatWhen(v.at)}, ${v.text.length} characters`),
      h('p', { class: 'vtext' }, preview),
      h(
        'div',
        { class: 'actions' },
        iconButton('reinsert', 'Restore this version into the composer', () => undefined, 'ib ab', 'Restore'),
        iconButton('copy', 'Copy this version', () => undefined, 'ib ab', 'Copy'),
      ),
    );
  }

  function savedTldrEl(m: MessageRecord): HTMLElement | null {
    if (!m.tldr) return null;
    const details = h('details', { class: 'tldr-saved' });
    details.open = openTldr.has(m.id) || search.trim() !== '';
    details.addEventListener('toggle', () => {
      if (details.open) openTldr.add(m.id);
      else openTldr.delete(m.id);
    });
    details.append(
      h(
        'summary',
        {},
        iconSpan('spark', 'sparkles', 13),
        'TL;DR',
        h('span', { class: 'src' }, sourceLabel(m.tldr.source)),
        iconSpan('chev', 'chevron', 14),
      ),
      renderSummary(m.tldr.text),
    );
    return details;
  }

  function itemEl(m: MessageRecord): HTMLElement {
    const long = m.text.length > PREVIEW_CHARS || m.text.split('\n').length > 6;
    const expanded = fullText.has(m.id);
    const shown = expanded || !long ? m.text : `${m.text.slice(0, PREVIEW_CHARS)}...`;
    const href = safeHref(m.convUrl);

    const meta = h(
      'div',
      { class: 'meta' },
      h('span', { class: `chip ${m.status}` }, STATUS_LABEL[m.status]),
      m.pinned ? h('span', { class: 'chip pin', title: 'Pinned', role: 'img', 'aria-label': 'Pinned' }, icon('pin', 12)) : null,
      href ? h('a', { class: 'conv', href }, m.convTitle) : h('span', { class: 'conv' }, m.convTitle),
      h('span', { class: 'when', title: new Date(m.updatedAt).toLocaleString() }, formatWhen(m.updatedAt)),
    );

    const text = h('p', { class: `text${expanded || !long ? '' : ' clamp'}` }, shown);

    const files = filesOf(m);
    const actions = h('div', { class: 'actions' });
    actions.append(
      iconButton('copy', 'Copy message text', () => void copy(m.text), 'ib ab', 'Copy'),
      iconButton(
        'reinsert',
        files.length > 0 ? 'Add message text and files to the composer' : 'Add message text to the composer',
        () => void reinsertMessage(m),
        'ib ab',
        'Re-insert',
      ),
    );
    const pinBtn = iconButton('pin', m.pinned ? 'Unpin this message' : 'Pin this message so cleanup never removes it', () => void togglePin(m));
    pinBtn.setAttribute('aria-pressed', String(m.pinned));
    actions.append(pinBtn);

    const downloadable = files.filter(canDownload);
    if (downloadable.length > 1) {
      actions.append(iconButton('download', `Download all files (${downloadable.length})`, () => void downloadAll(files), 'ib ab', String(downloadable.length)));
    }
    if (m.status === 'draft' && m.versions.length > 0) {
      const versionsOpen = showVersions.has(m.id);
      const label = `${versionsOpen ? 'Hide' : 'Restore'} previous version${m.versions.length > 1 ? 's' : ''} (${m.versions.length})`;
      const vb = iconButton(
        'history',
        label,
        () => {
          if (versionsOpen) showVersions.delete(m.id);
          else showVersions.add(m.id);
          render();
        },
        'ib ab',
        `Versions ${m.versions.length}`,
      );
      vb.setAttribute('aria-pressed', String(versionsOpen));
      actions.append(vb);
    }
    if (m.convId !== 'new') {
      const isPaused = excluded.has(m.convId);
      actions.append(
        iconButton(
          isPaused ? 'play' : 'pause',
          isPaused ? 'Resume saving for this chat' : 'Pause saving for this chat',
          () => void togglePause(m.convId),
        ),
      );
    }
    const confirming = confirmDeleteId === m.id;
    const onDelete = (): void => {
      if (confirmDeleteId === m.id) {
        window.clearTimeout(confirmTimer);
        void remove(m.id);
        return;
      }
      confirmDeleteId = m.id;
      window.clearTimeout(confirmTimer);
      confirmTimer = window.setTimeout(() => {
        confirmDeleteId = null;
        render();
      }, DELETE_CONFIRM_MS);
      render();
    };
    actions.append(
      confirming
        ? iconButton('trash', 'Click again to delete this message', onDelete, 'ib confirm push', 'Delete?')
        : iconButton('trash', 'Delete message', onDelete, 'ib danger push'),
    );

    const li = h('li', { class: 'item' }, meta, text);
    if (long) {
      const moreText = h('button', { class: 'btn link', type: 'button' }, expanded ? 'Show less' : 'Show more');
      moreText.addEventListener('click', () => {
        if (expanded) fullText.delete(m.id);
        else fullText.add(m.id);
        render();
      });
      li.appendChild(moreText);
    }
    const saved = savedTldrEl(m);
    if (saved) li.appendChild(saved);
    if (files.length > 0) li.appendChild(filesEl(files));
    if (attachFailed.has(m.id)) {
      li.appendChild(
        h('p', { class: 'note', role: 'alert' }, 'Could not re-attach automatically. Download the files above and add them to the chat by hand.'),
      );
    }

    if (showVersions.has(m.id)) {
      const ul = h('ul', { class: 'versions', 'aria-label': 'Previous versions' });
      for (const v of [...m.versions].reverse()) {
        const row = versionRow(v);
        const [restoreBtn, copyBtn] = Array.from(row.querySelectorAll('button'));
        restoreBtn?.addEventListener('click', () => void reinsert(v.text));
        copyBtn?.addEventListener('click', () => void copy(v.text));
        ul.appendChild(row);
      }
      li.appendChild(ul);
    }
    li.appendChild(actions);
    return li;
  }

  /** Tab highlight, saving state, filter controls. */
  function syncChrome(): void {
    for (const b of tabBtns) {
      const on = b.dataset.tab === tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    const selected = tabBtns.find((b) => b.dataset.tab === tab);
    if (selected && selected.offsetWidth > 0) {
      thumb.style.width = `${selected.offsetWidth}px`;
      thumb.style.transform = `translateX(${selected.offsetLeft}px)`;
    }

    const conv = getConversation().convId;
    const isPaused = excluded.has(conv);
    stateText.data = isPaused ? 'Paused' : 'Saving';
    pauseBtn.classList.toggle('off', isPaused);
    pauseBtn.disabled = conv === 'new';
    const stateLabel =
      conv === 'new'
        ? 'Send a first message in this chat before pausing it.'
        : isPaused
          ? 'Saving is paused in this chat. Click to resume.'
          : 'Saving is on in this chat. Click to pause.';
    pauseBtn.title = stateLabel;
    pauseBtn.setAttribute('aria-label', isPaused ? 'Resume saving in this chat' : 'Pause saving in this chat');

    const dateOrChat = thisChatOnly || fromDate !== '' || toDate !== '';
    filterBadge.hidden = !dateOrChat;
    filterBtn.setAttribute('aria-expanded', String(filtersOpen));
    filtersRow.hidden = !filtersOpen;
    thisChatBtn.setAttribute('aria-pressed', String(thisChatOnly));
    clearBtn.hidden = !filtersActive();
  }

  function render(): void {
    if (!open) return;
    const scroll = list.scrollTop;
    list.replaceChildren();
    if (loadError) {
      list.appendChild(h('li', { class: 'empty' }, h('p', {}, `Could not load history: ${loadError}`)));
    } else if (items.length === 0) {
      const none = filtersActive()
        ? 'No matches. Try other words, or clear the filters.'
        : tab === 'pinned'
          ? 'Nothing pinned yet. Pin a message to keep it when old data is cleaned up.'
          : tab === 'reply'
            ? 'No replies saved yet. Replies are saved when Claude finishes writing them.'
            : 'Nothing saved yet. Start typing in the chat box and your message is saved automatically.';
      list.appendChild(
        loading
          ? h('li', { class: 'loading' }, 'Loading...')
          : h('li', { class: 'empty' }, h('span', { class: 'ico' }, icon(filtersActive() ? 'search' : 'inbox', 20)), h('p', {}, none)),
      );
    } else {
      let lastGroup = '';
      for (const m of items) {
        const group = groupLabel(m.updatedAt);
        if (group !== lastGroup) {
          list.appendChild(h('li', { class: 'group', role: 'presentation' }, group));
          lastGroup = group;
        }
        list.appendChild(itemEl(m));
      }
    }
    syncChrome();
    moreBtn.hidden = nextBefore === null;
    moreBtn.disabled = loading;
    list.scrollTop = scroll;
  }

  // ---- open / close ----

  function setOpen(next: boolean, focusSearch = false): void {
    open = next;
    panel.hidden = !next;
    fab.setAttribute('aria-expanded', String(next));
    if (next) {
      list.classList.add('enter');
      window.setTimeout(() => list.classList.remove('enter'), 900);
      render();
      void load(false);
      (focusSearch ? searchInput : closeBtn).focus();
    } else {
      fab.focus();
    }
  }

  // Tabs, search and filters.
  for (const b of tabBtns) {
    b.addEventListener('click', () => {
      tab = b.dataset.tab as Tab;
      requery();
    });
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const i = TABS.findIndex((t) => t.id === tab);
      const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
      if (!next) return;
      tab = next.id;
      requery();
      tabBtns.find((x) => x.dataset.tab === tab)?.focus();
    });
  }
  searchInput.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      search = searchInput.value;
      requery();
    }, SEARCH_DEBOUNCE_MS);
  });
  thisChatBtn.addEventListener('click', () => {
    thisChatOnly = !thisChatOnly;
    requery();
  });
  filterBtn.addEventListener('click', () => {
    filtersOpen = !filtersOpen;
    syncChrome();
  });
  fromInput.addEventListener('change', () => {
    fromDate = fromInput.value;
    requery();
  });
  toInput.addEventListener('change', () => {
    toDate = toInput.value;
    requery();
  });
  clearBtn.addEventListener('click', () => {
    search = '';
    thisChatOnly = false;
    fromDate = '';
    toDate = '';
    searchInput.value = '';
    fromInput.value = '';
    toInput.value = '';
    requery();
  });
  pauseBtn.addEventListener('click', () => void togglePause(getConversation().convId));

  closeBtn.addEventListener('click', () => setOpen(false));
  moreBtn.addEventListener('click', () => void load(true));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
    }
  });

  // ---- the floating button: click to open, drag to move, position remembered ----

  let dragged = false;
  const place = (x: number, y: number): void => {
    const maxX = Math.max(0, window.innerWidth - FAB_SIZE);
    const maxY = Math.max(0, window.innerHeight - FAB_SIZE);
    fab.style.left = `${Math.min(Math.max(0, x), maxX)}px`;
    fab.style.top = `${Math.min(Math.max(0, y), maxY)}px`;
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
  };
  let fracPos: { fx: number; fy: number } | null = null;
  const applyFrac = (): void => {
    if (!fracPos) return;
    place(fracPos.fx * (window.innerWidth - FAB_SIZE), fracPos.fy * (window.innerHeight - FAB_SIZE));
  };
  void chrome.storage.local.get(FAB_KEY).then((r) => {
    const v = r[FAB_KEY] as { fx?: unknown; fy?: unknown } | undefined;
    if (v && typeof v.fx === 'number' && typeof v.fy === 'number') {
      fracPos = { fx: Math.min(1, Math.max(0, v.fx)), fy: Math.min(1, Math.max(0, v.fy)) };
      applyFrac();
    }
  });
  window.addEventListener('resize', applyFrac, { passive: true });

  fab.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const rect = fab.getBoundingClientRect();
    const dx = e.clientX - rect.left;
    const dy = e.clientY - rect.top;
    const startX = e.clientX;
    const startY = e.clientY;
    dragged = false;
    fab.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent): void => {
      if (!dragged && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragged = true;
      place(ev.clientX - dx, ev.clientY - dy);
    };
    const up = (): void => {
      fab.removeEventListener('pointermove', move);
      fab.removeEventListener('pointerup', up);
      fab.removeEventListener('pointercancel', up);
      if (!dragged) return;
      const r = fab.getBoundingClientRect();
      fracPos = {
        fx: r.left / Math.max(1, window.innerWidth - FAB_SIZE),
        fy: r.top / Math.max(1, window.innerHeight - FAB_SIZE),
      };
      void chrome.storage.local.set({ [FAB_KEY]: fracPos });
    };
    fab.addEventListener('pointermove', move);
    fab.addEventListener('pointerup', up);
    fab.addEventListener('pointercancel', up);
  });
  fab.addEventListener('click', () => {
    if (dragged) {
      dragged = false; // the click that ends a drag is not a request to open
      return;
    }
    setOpen(!open);
  });

  // A soft ripple on the button when something is saved, at most every few seconds.
  bus.on('status', (st) => {
    if (st.kind !== 'saved' || Date.now() - pulseAt < 4000) return;
    pulseAt = Date.now();
    fab.classList.remove('pulse');
    void fab.offsetWidth; // restart the animation
    fab.classList.add('pulse');
    window.setTimeout(() => fab.classList.remove('pulse'), 1000);
  });

  // Shortcut from the service worker (Alt+Shift+H by default).
  bus.on('panel', (e) => {
    if (e.action === 'toggle') setOpen(!open, true);
    else setOpen(e.action === 'open', e.action === 'open');
  });

  // ---- freshness: this tab's saves, other tabs' changes, settings ----

  const scheduleRefresh = (): void => {
    if (!open || refreshTimer) return;
    const wait = Math.max(0, lastRefresh + REFRESH_THROTTLE_MS - Date.now());
    refreshTimer = window.setTimeout(() => {
      refreshTimer = 0;
      if (open) void load(false);
    }, wait);
  };
  // Throttled, so a save on every keystroke does not re-render the list every time.
  bus.on('saved', scheduleRefresh);
  onRemoteChange(scheduleRefresh);
  bus.on('conversation', () => {
    if (!open) return;
    syncChrome();
    if (thisChatOnly) requery();
  });
  void getSettings().then((s) => {
    excluded = new Set(s.excludedConvIds);
    render();
  });
  onSettingsChanged((s) => {
    excluded = new Set(s.excludedConvIds);
    render();
  });
}
