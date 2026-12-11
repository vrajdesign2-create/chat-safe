// Draft capture: watches the composer, saves what is typed and attached, keeps versions, and
// detects sends. All claude.ai specifics live in adapter.ts. Storage goes through the service worker.
import { callDb, putAttachmentFile } from '../shared/messaging';
import { DEFAULT_SETTINGS, onDataCleared, onSettingsChanged } from '../shared/settings';
import type { MessageRecord, Settings } from '../shared/types';
import { notifyChange, onRemoteChange } from '../shared/sync';
import { uuid, warn } from '../shared/util';
import * as adapter from './adapter';
import type { ConversationInfo } from './adapter';
import { fileKey, formatSize, makeThumb, MB } from './attachments';
import { bus } from './bus';
import {
  applyTextChange,
  initialVersionState,
  needsPreserve,
  pushVersion,
  type VersionState,
} from './draft-logic';

const DEBOUNCE_MS = 400;
/** Under continuous typing, still save at least this often. */
const MAX_WAIT_MS = 2000;
const SEND_WATCH_MS = 5000;
const SEND_POLL_MS = 100;
const AWAIT_REAL_ID_MS = 30_000;
const RETRY_MS = 5000;
const MAX_TRACKED_CONVS = 20;
const SCAN_DELAY_MS = 600;
/** A file attached this recently may not have a card in the composer yet, so never judge it. */
const CARD_GRACE_MS = 5000;

/** A file (or reference) attached to the current draft, tracked in memory. */
interface LocalAtt {
  id: string;
  name: string;
  size: number;
  mime: string;
  lastModified: number;
  key: string;
  /** Taken out of the composer before sending. */
  removed: boolean;
  /** Added from Drive, a connector or a project: no local bytes. */
  reference: boolean;
  /** In the composer during this page session. Loaded ones are not: a reload clears the page. */
  live: boolean;
  addedAt: number;
}

/** In-memory state for the draft of one conversation. */
interface DraftState {
  convId: string;
  record: MessageRecord | null;
  vs: VersionState;
  attachments: Map<string, LocalAtt>;
  /** Loaded from storage this page session and not yet edited. */
  justLoaded: boolean;
  /** The composer held non-blank text for this record during this session. */
  touched: boolean;
  /** The newest in-memory version has not reached storage yet. */
  unsaved: boolean;
}

interface ErrorInfo {
  kind: 'quota' | 'context' | 'other';
  message: string;
}

function classify(err: unknown): ErrorInfo {
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  if (name === 'QuotaExceededError') {
    return {
      kind: 'quota',
      message: 'Not saved: browser storage is full. Free up space or lower the attachment cap in ChatSafe settings.',
    };
  }
  if (/context invalidated|receiving end does not exist|no response from/i.test(msg)) {
    return { kind: 'context', message: 'ChatSafe was updated or reloaded. Refresh this page to keep saving.' };
  }
  return { kind: 'other', message: `Not saved: ${msg}` };
}

function liveAtts(st: DraftState): LocalAtt[] {
  return [...st.attachments.values()].filter((a) => a.live);
}

class DraftCapture {
  private settings: Settings = DEFAULT_SETTINGS;
  private composer: HTMLElement | null = null;
  private composerObserver: MutationObserver | null = null;
  private boxObserver: MutationObserver | null = null;
  private bodyObserver: MutationObserver | null = null;
  private attachTimer = 0;
  private scanTimer = 0;

  private dirty = false;
  private firstDirtyAt = 0;
  private dirtyCtx: ConversationInfo | null = null;
  private timer = 0;

  private queue: Promise<void> = Promise.resolve();
  private uploadChain: Promise<void> = Promise.resolve();
  private drafts = new Map<string, DraftState>();
  private activeConvId = '';
  private sendWatch = 0;
  private awaitingRealId: { id: string; until: number } | null = null;
  private retryTimer = 0;
  private dead = false;

  /** Set once the composer cards have been seen. Until then an empty card list means "unknown". */
  private chipsWorked = false;
  private pendingCaptures = 0;
  /** Names of files we could not store (too big, upload failed). A card for one is not a Drive file. */
  private declinedNames = new Set<string>();

  /** The file cards in the composer have been read at least once, so their absence means something. */
  get chipsReadable(): boolean {
    return this.chipsWorked;
  }

  start(settings: Settings): void {
    this.settings = settings;
    onSettingsChanged((s) => (this.settings = s));

    // "Delete all saved data" in settings: forget cached records so they are not written back.
    onDataCleared(() => {
      this.enqueue(async () => {
        this.drafts.clear();
        this.awaitingRealId = null;
        // Whatever is in the composer right now is saved again as a fresh draft.
        if (this.composer?.isConnected && adapter.readComposerText(this.composer).trim() !== '') this.schedule();
      });
    });

    // Another tab sent the draft this tab still has cached: drop it so it is not written back as a draft.
    onRemoteChange((tick) => {
      if (tick.kind !== 'sent') return;
      this.enqueue(async () => {
        this.drafts.delete(tick.convId);
      });
    });

    bus.on('deleted', (id) => {
      for (const st of this.drafts.values()) {
        if (st.record?.id === id) {
          st.record = null;
          st.touched = false;
          st.unsaved = false;
          st.attachments = new Map();
        }
      }
    });

    // Sends are detected by the send guard (guard.ts), which calls notifySendTriggered().

    // Files are copied at the moment they are attached, in the capture phase on window, before
    // the page reads or clears them.
    window.addEventListener('paste', this.onPaste, true);
    window.addEventListener('drop', this.onDrop, true);
    window.addEventListener('change', this.onFileChange, true);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flush();
    });
    window.addEventListener('pagehide', () => this.flush());
    window.addEventListener('beforeunload', () => this.flush());

    // The content script runs in an isolated world, so patching history.pushState here would not
    // see the page's own calls. The Navigation API events are DOM events and do cross worlds.
    const nav = (window as unknown as { navigation?: EventTarget }).navigation;
    if (nav) {
      nav.addEventListener('navigate', () => this.flush());
      nav.addEventListener('currententrychange', this.onLocationMaybeChanged);
    } else {
      window.setInterval(this.onLocationMaybeChanged, 500);
    }
    window.addEventListener('popstate', this.onLocationMaybeChanged);

    // Re-attach when claude.ai re-mounts the composer. The callback only sets a timer.
    this.bodyObserver = new MutationObserver(() => {
      if (this.attachTimer) return;
      this.attachTimer = window.setTimeout(() => {
        this.attachTimer = 0;
        this.tryAttach();
      }, 500);
    });
    this.bodyObserver.observe(document.body ?? document.documentElement, { childList: true, subtree: true });

    this.onLocationMaybeChanged();
    this.tryAttach();
  }

  // ---- composer attach ----

  private tryAttach(): void {
    if (this.dead) return;
    if (this.composer?.isConnected) return;
    const el = adapter.findComposer();
    if (el === this.composer) return;

    this.composer?.removeEventListener('input', this.onInput);
    this.composerObserver?.disconnect();
    this.boxObserver?.disconnect();
    this.composer = el;
    bus.emit('composer', el);
    if (!el) return;

    el.addEventListener('input', this.onInput);
    this.composerObserver = new MutationObserver(this.onInput);
    this.composerObserver.observe(el, { childList: true, subtree: true, characterData: true });

    // Cards for attached files appear around the composer, so watch its box for them.
    const box = adapter.getAttachmentWatchRoot();
    if (box) {
      this.boxObserver = new MutationObserver(this.onBoxMutation);
      this.boxObserver.observe(box, { childList: true, subtree: true });
    }

    this.onLocationMaybeChanged();
    this.enqueue(() => this.ensureLoaded(adapter.getConversation().convId));
    // Text already present (restored by the page, or the composer re-mounted): save it.
    if (adapter.readComposerText(el).trim() !== '') this.schedule();
    this.onBoxMutation();
  }

  // ---- location ----

  private onLocationMaybeChanged = (): void => {
    const ctx = adapter.getConversation();
    if (ctx.convId === this.activeConvId) return;
    this.activeConvId = ctx.convId;
    bus.emit('conversation', ctx);

    const awaiting = this.awaitingRealId;
    if (awaiting && ctx.convId !== 'new' && Date.now() < awaiting.until) {
      this.awaitingRealId = null;
      this.enqueue(() => this.relinkSent(awaiting.id, ctx));
    }
    this.enqueue(() => this.ensureLoaded(ctx.convId));
  };

  /** A message sent from a "new" chat gets its real conversation id once the URL changes. */
  private async relinkSent(id: string, ctx: ConversationInfo): Promise<void> {
    const rec = await callDb('getMessage', id);
    if (!rec) return;
    await callDb('putMessage', { ...rec, convId: ctx.convId, convUrl: ctx.convUrl, convTitle: ctx.convTitle });
    bus.emit('saved', rec);
  }

  // ---- scheduling ----

  private onInput = (): void => this.schedule();

  private schedule(): void {
    if (this.dead) return;
    const now = Date.now();
    if (!this.dirty) {
      this.dirty = true;
      this.firstDirtyAt = now;
      this.dirtyCtx = adapter.getConversation();
    }
    window.clearTimeout(this.timer);
    const wait = Math.min(DEBOUNCE_MS, Math.max(0, this.firstDirtyAt + MAX_WAIT_MS - now));
    this.timer = window.setTimeout(() => this.flush(), wait);
  }

  /** Saves pending changes now. Safe to call from unload handlers: it reads the DOM synchronously. */
  flush(): void {
    window.clearTimeout(this.timer);
    if (!this.dirty) return;
    if (this.sendWatch) {
      // A send is being tracked; it already saved the text. Check again once it settles.
      this.timer = window.setTimeout(() => this.flush(), 200);
      return;
    }
    const ctx = this.dirtyCtx ?? adapter.getConversation();
    this.dirty = false;
    this.dirtyCtx = null;
    if (!this.composer?.isConnected) return;
    const text = adapter.readComposerText(this.composer);
    this.enqueue(() => this.persist(ctx, text));
  }

  // ---- send detection ----

  /**
   * Call when a send has just been triggered (Enter, or the Send button). Reads the composer
   * text right now, before the page clears it, saves it, then marks it sent once the composer
   * empties. If the composer does not empty within a few seconds the send did not happen.
   * A message with files and no text counts too, and is confirmed by the file cards disappearing.
   */
  notifySendTriggered(): void {
    if (this.dead || this.sendWatch || !this.composer?.isConnected) return;
    const text = adapter.readComposerText(this.composer);
    const names = adapter.listComposerAttachmentNames();
    const ctx = adapter.getConversation();
    const blankSend = text.trim() === '';
    if (blankSend && this.countAttachments(this.drafts.get(ctx.convId), names) === 0) return;
    if (this.isPaused(ctx.convId)) return;

    // This save covers whatever the debounce was waiting for.
    window.clearTimeout(this.timer);
    this.dirty = false;
    this.dirtyCtx = null;
    this.enqueue(() => this.persist(ctx, text));
    // Which files are still in the composer at the moment of sending.
    this.enqueue(() => this.reconcile(ctx.convId, names));

    const started = Date.now();
    this.sendWatch = window.setInterval(() => {
      const el = this.composer?.isConnected ? this.composer : adapter.findComposer();
      const textGone = !!el && adapter.readComposerText(el).trim() === '';
      const cleared = blankSend
        ? textGone && this.chipsWorked && adapter.listComposerAttachmentNames().length === 0
        : textGone;
      if (cleared) {
        this.stopSendWatch();
        this.enqueue(() => this.markSent(ctx, text));
      } else if (Date.now() - started > SEND_WATCH_MS) {
        this.stopSendWatch();
      }
    }, SEND_POLL_MS);
  }

  private stopSendWatch(): void {
    window.clearInterval(this.sendWatch);
    this.sendWatch = 0;
  }

  // ---- attachments in the composer ----

  /**
   * How many files are in the composer right now. Uses the page's file cards when they can be
   * read, otherwise the files captured in this page session.
   */
  attachmentCount(): number {
    const st = this.drafts.get(adapter.getConversation().convId);
    return this.countAttachments(st, adapter.listComposerAttachmentNames());
  }

  private countAttachments(st: DraftState | undefined, cardNames: string[]): number {
    if (this.chipsWorked || cardNames.length > 0) return cardNames.length;
    return st ? liveAtts(st).filter((a) => !a.removed).length : 0;
  }

  private onPaste = (e: ClipboardEvent): void => {
    const files = e.clipboardData?.files;
    if (!files?.length) return;
    if (!this.composer || !(e.target instanceof Node) || !this.composer.contains(e.target)) return;
    this.captureFiles(Array.from(files));
  };

  private onDrop = (e: DragEvent): void => {
    const files = e.dataTransfer?.files;
    if (!files?.length || adapter.insideDialog(e.target)) return;
    this.captureFiles(Array.from(files));
  };

  private onFileChange = (e: Event): void => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file' || !input.files?.length) return;
    if (!adapter.isComposerFileInput(input)) return;
    this.captureFiles(Array.from(input.files)); // File objects stay valid after the page clears the input
  };

  private captureFiles(files: File[]): void {
    if (this.dead || files.length === 0) return;
    const ctx = adapter.getConversation();
    const text = this.composer?.isConnected ? adapter.readComposerText(this.composer) : '';
    this.pendingCaptures += 1;
    this.enqueue(async () => {
      try {
        await this.addAttachments(ctx, text, files);
      } finally {
        this.pendingCaptures -= 1;
      }
    });
  }

  private async addAttachments(ctx: ConversationInfo, text: string, files: File[]): Promise<void> {
    if (this.isPaused(ctx.convId)) {
      bus.emit('status', { kind: 'paused' });
      return;
    }
    const st = await this.ensureLoaded(ctx.convId);
    const capBytes = this.settings.attachmentMaxMB * MB;
    const now = Date.now();
    const fresh: { file: File; att: LocalAtt }[] = [];
    const tooBig: LocalAtt[] = [];

    for (const file of files) {
      const key = fileKey(file);
      const existing = [...st.attachments.values()].find((a) => !a.reference && a.key === key);
      if (existing) {
        // Same file again: do not store a second copy, just note it is back in the composer.
        existing.live = true;
        existing.addedAt = now;
        if (existing.removed) {
          existing.removed = false;
          await callDb('setAttachmentRemoved', [existing.id], false);
        }
        continue;
      }
      const att: LocalAtt = {
        id: uuid(),
        name: file.name,
        size: file.size,
        mime: file.type,
        lastModified: file.lastModified,
        key,
        removed: false,
        reference: false,
        live: true,
        addedAt: now,
      };
      st.attachments.set(att.id, att);
      if (file.size > capBytes) {
        // Too big to keep. Its name stays on the message so the user knows it was attached.
        tooBig.push(att);
        continue;
      }
      fresh.push({ file, att });
    }

    if (fresh.length === 0 && tooBig.length === 0) return;

    if (!st.record) await this.adoptOtherDraft(st);
    let rec = st.record;
    if (!rec) {
      rec = this.newDraft(ctx, text, now);
      st.vs = initialVersionState([], now, '');
      st.touched = text.trim() !== '';
      st.justLoaded = false;
    }
    for (const a of tooBig) {
      await callDb('putAttachmentMeta', {
        id: a.id,
        messageId: rec.id,
        name: a.name,
        mime: a.mime,
        size: a.size,
        lastModified: a.lastModified,
        thumb: null,
        referenceOnly: false,
        removedBeforeSend: false,
        purged: 'size',
        createdAt: now,
      });
    }
    const newIds = [...tooBig.map((a) => a.id), ...fresh.map((f) => f.att.id)];
    rec = { ...rec, attachmentIds: [...rec.attachmentIds, ...newIds], updatedAt: now };
    st.record = rec;
    await this.save(st, rec);
    if (tooBig.length > 0) {
      // After save(), which sets the status to "saved". A following upload replaces this message.
      bus.emit('status', {
        kind: 'error',
        message: `Not saved: ${tooBig.map((a) => a.name).join(', ')} is larger than the ${this.settings.attachmentMaxMB} MB attachment cap. Raise the cap in ChatSafe settings.`,
        fatal: false,
      });
    }

    // Uploads run one at a time in the background so a big file never blocks saving text.
    const messageId = rec.id;
    for (const { file, att } of fresh) {
      this.uploadChain = this.uploadChain.then(() => this.uploadOne(st, file, att, messageId));
    }
  }

  private async uploadOne(st: DraftState, file: File, att: LocalAtt, messageId: string): Promise<void> {
    if (this.dead) return;
    bus.emit('status', { kind: 'working', message: `Saving ${file.name} (${formatSize(file.size)})...` });
    try {
      const thumb = await makeThumb(file);
      await putAttachmentFile(file, {
        id: att.id,
        messageId,
        name: file.name,
        mime: file.type,
        size: file.size,
        lastModified: file.lastModified,
        thumb,
        referenceOnly: false,
        removedBeforeSend: att.removed,
        purged: null,
        createdAt: Date.now(),
      });
      bus.emit('status', { kind: 'saved', at: Date.now() });
      if (st.record) bus.emit('saved', st.record);
    } catch (err) {
      this.enqueue(() => this.dropAttachment(st, att.id));
      this.reportError(err);
    }
  }

  /** An upload failed: stop listing the file on the draft so it does not point at nothing. */
  private async dropAttachment(st: DraftState, id: string): Promise<void> {
    const name = st.attachments.get(id)?.name;
    if (name) this.declinedNames.add(name);
    st.attachments.delete(id);
    const rec = st.record;
    if (rec?.attachmentIds.includes(id)) {
      st.record = { ...rec, attachmentIds: rec.attachmentIds.filter((x) => x !== id), updatedAt: Date.now() };
      await this.save(st, st.record);
    }
  }

  private onBoxMutation = (): void => {
    if (this.scanTimer || this.dead) return;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = 0;
      const names = adapter.listComposerAttachmentNames();
      const convId = adapter.getConversation().convId;
      this.enqueue(() => this.reconcile(convId, names));
    }, SCAN_DELAY_MS);
  };

  /**
   * Compares the file cards the page shows with the files we hold, to mark ones the user took out
   * ("removed before send") and to note files that came from Drive or projects (reference only).
   * Cautious by design: it does nothing until cards have been seen at least once, because an
   * empty list could just mean the selectors are wrong.
   */
  private async reconcile(convId: string, names: string[]): Promise<void> {
    const st = this.drafts.get(convId);
    if (!st) return;
    if (names.length > 0) this.chipsWorked = true;
    if (!this.chipsWorked) return;

    const now = Date.now();
    const live = liveAtts(st);
    const locals = live.filter((a) => !a.reference);
    const refs = live.filter((a) => a.reference);

    // Pair each stored file with a card by name.
    const usedCards = new Set<number>();
    const present = new Set<string>();
    const pair = (a: LocalAtt): void => {
      const i = names.findIndex((n, idx) => !usedCards.has(idx) && n !== '' && n.includes(a.name));
      if (i >= 0) {
        usedCards.add(i);
        present.add(a.id);
      }
    };
    locals.forEach(pair);
    refs.forEach(pair);

    // Cards nothing matched. Nameless ones (image previews) account for files that matched no name.
    const stray = names
      .map((name, i) => ({ name, i }))
      .filter((c) => !usedCards.has(c.i))
      .sort((a, b) => (a.name === '' ? 0 : 1) - (b.name === '' ? 0 : 1));
    const unmatched = locals.filter((a) => !present.has(a.id));
    const explained = Math.min(stray.length, unmatched.length);
    unmatched.slice(0, explained).forEach((a) => present.add(a.id));
    const leftover = stray.slice(explained).filter((c) => c.name !== '');

    const gone = live.filter((a) => !present.has(a.id) && !a.removed && now - a.addedAt > CARD_GRACE_MS);
    const back = live.filter((a) => present.has(a.id) && a.removed);
    if (gone.length > 0) {
      await callDb('setAttachmentRemoved', gone.map((a) => a.id), true);
      gone.forEach((a) => (a.removed = true));
    }
    if (back.length > 0) {
      await callDb('setAttachmentRemoved', back.map((a) => a.id), false);
      back.forEach((a) => (a.removed = false));
    }

    // Cards that match no file we captured are from Drive, a connector or a project.
    const quiet = this.pendingCaptures === 0 && !locals.some((a) => now - a.addedAt <= CARD_GRACE_MS);
    if (quiet && convId === this.activeConvId && leftover.length > 0) {
      const known = new Set([...st.attachments.values()].filter((a) => a.reference).map((a) => a.name));
      const fresh = [...new Set(leftover.map((c) => c.name))].filter((n) => !known.has(n) && !this.declinedNames.has(n));
      if (fresh.length > 0) await this.addReferences(st, fresh);
    }
  }

  private async addReferences(st: DraftState, names: string[]): Promise<void> {
    const ctx = adapter.getConversation();
    const now = Date.now();
    let rec = st.record;
    if (!rec) {
      const text = this.composer?.isConnected ? adapter.readComposerText(this.composer) : '';
      rec = this.newDraft(ctx, text, now);
      st.vs = initialVersionState([], now, '');
      st.touched = text.trim() !== '';
      st.justLoaded = false;
    }
    const ids: string[] = [];
    for (const name of names) {
      const id = uuid();
      await callDb('putAttachmentMeta', {
        id,
        messageId: rec.id,
        name,
        mime: '',
        size: 0,
        lastModified: 0,
        thumb: null,
        referenceOnly: true,
        removedBeforeSend: false,
        purged: null,
        createdAt: now,
      });
      st.attachments.set(id, {
        id,
        name,
        size: 0,
        mime: '',
        lastModified: 0,
        key: `ref|${name}`,
        removed: false,
        reference: true,
        live: true,
        addedAt: now,
      });
      ids.push(id);
    }
    rec = { ...rec, attachmentIds: [...rec.attachmentIds, ...ids], updatedAt: now };
    st.record = rec;
    await this.save(st, rec);
  }

  // ---- queue and persistence ----

  /** Runs storage work strictly in order so records never race each other. */
  private enqueue(fn: () => Promise<unknown>): void {
    this.queue = this.queue
      .then(fn)
      .then(() => undefined)
      .catch((err) => this.reportError(err));
  }

  private isPaused(convId: string): boolean {
    return this.settings.pauseSaving || this.settings.excludedConvIds.includes(convId);
  }

  private reportError(err: unknown): void {
    const info = classify(err);
    warn('save failed:', err);
    bus.emit('status', { kind: 'error', message: info.message, fatal: info.kind === 'context' });
    if (info.kind === 'context') {
      this.dead = true;
      return;
    }
    window.clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.enqueue(() => this.retryUnsaved()), RETRY_MS);
  }

  private async retryUnsaved(): Promise<void> {
    for (const st of this.drafts.values()) {
      if (st.unsaved && st.record) await this.save(st, st.record);
    }
  }

  /** The files of a stored draft, as they are known to this page session (none is in the composer yet). */
  private async loadAttachments(rec: MessageRecord): Promise<Map<string, LocalAtt>> {
    const attachments = new Map<string, LocalAtt>();
    if (rec.attachmentIds.length === 0) return attachments;
    for (const m of await callDb('getAttachmentMetas', rec.attachmentIds)) {
      attachments.set(m.id, {
        id: m.id,
        name: m.name,
        size: m.size,
        mime: m.mime,
        lastModified: m.lastModified,
        key: m.referenceOnly ? `ref|${m.name}` : fileKey({ name: m.name, size: m.size, lastModified: m.lastModified, type: m.mime }),
        removed: m.removedBeforeSend,
        reference: m.referenceOnly,
        live: false, // from an earlier page session, so not in the composer now
        addedAt: 0,
      });
    }
    return attachments;
  }

  /**
   * Before creating a first draft, look again: another tab on the same chat may have created one
   * a moment ago. Adopting it keeps one live draft per chat; its text is kept as a version when
   * this tab's text differs (justLoaded drives that in persist).
   */
  private async adoptOtherDraft(st: DraftState): Promise<void> {
    if (st.record || this.isPaused(st.convId)) return;
    const other = await callDb('getLatestDraft', st.convId);
    if (!other) return;
    st.record = other;
    st.vs = initialVersionState(other.versions, other.updatedAt, other.text);
    st.attachments = await this.loadAttachments(other);
    st.justLoaded = true;
    st.touched = false;
  }

  /** Makes sure we know the stored draft (if any) for a conversation. */
  private async ensureLoaded(convId: string): Promise<DraftState> {
    const known = this.drafts.get(convId);
    if (known) return known;

    const existing = this.isPaused(convId) ? undefined : await callDb('getLatestDraft', convId);
    const attachments = existing ? await this.loadAttachments(existing) : new Map<string, LocalAtt>();
    const state: DraftState = {
      convId,
      record: existing ?? null,
      vs: existing
        ? initialVersionState(existing.versions, existing.updatedAt, existing.text)
        : initialVersionState([], Date.now(), ''),
      attachments,
      justLoaded: !!existing,
      touched: false,
      unsaved: false,
    };
    this.drafts.set(convId, state);
    if (this.drafts.size > MAX_TRACKED_CONVS) {
      const oldest = this.drafts.keys().next().value;
      if (oldest !== undefined && oldest !== convId && oldest !== this.activeConvId) this.drafts.delete(oldest);
    }
    return state;
  }

  private newDraft(ctx: ConversationInfo, text: string, now: number): MessageRecord {
    return {
      id: uuid(),
      convId: ctx.convId,
      convUrl: ctx.convUrl,
      convTitle: ctx.convTitle,
      role: 'user',
      status: 'draft',
      text,
      versions: [],
      attachmentIds: [],
      tldr: null,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      contentHash: '',
    };
  }

  private async save(st: DraftState, record: MessageRecord): Promise<void> {
    st.unsaved = true;
    await callDb('putMessage', record);
    st.unsaved = false;
    bus.emit('saved', record);
    bus.emit('status', { kind: 'saved', at: record.updatedAt });
  }

  private async persist(ctx: ConversationInfo, text: string): Promise<void> {
    if (this.isPaused(ctx.convId)) {
      bus.emit('status', { kind: 'paused' });
      return;
    }
    const st = await this.ensureLoaded(ctx.convId);
    const now = Date.now();
    const blank = text.trim() === '';
    if (!st.record && !blank) await this.adoptOtherDraft(st);
    const rec = st.record;

    if (blank) {
      // Cleared (Delete, Cut, page reset) without a send: keep the last text recoverable.
      if (rec && st.touched && rec.text.trim() !== '') {
        st.vs = applyTextChange(st.vs, rec.text, '', now);
        st.touched = false;
        st.record = { ...rec, versions: st.vs.versions, updatedAt: now };
        await this.save(st, st.record);
      }
      // Files still in the composer keep the "saved" indicator visible.
      const filesPresent = liveAtts(st).some((a) => !a.removed);
      if (st.record && filesPresent) bus.emit('status', { kind: 'saved', at: st.record.updatedAt });
      else bus.emit('status', { kind: 'idle' });
      return;
    }

    if (!rec) {
      const created = this.newDraft(ctx, text, now);
      st.record = created;
      st.vs = initialVersionState([], now, '');
      st.touched = true;
      st.justLoaded = false;
      await this.save(st, created);
      return;
    }

    if (text === rec.text) {
      st.touched = true;
      st.justLoaded = false;
      if (st.unsaved) await this.save(st, rec);
      else bus.emit('status', { kind: 'saved', at: rec.updatedAt });
      return;
    }

    let vs = st.vs;
    let base = rec;
    // Another tab may have edited this same draft since we last wrote it. Overwriting its text
    // would lose it, so look again and keep that text as a version first.
    const fresh = await callDb('getLatestDraft', ctx.convId);
    if (fresh && fresh.id === rec.id && fresh.updatedAt > rec.updatedAt && fresh.text !== rec.text) {
      base = { ...rec, text: fresh.text, versions: fresh.versions };
      vs = pushVersion(initialVersionState(fresh.versions, fresh.updatedAt, fresh.text), fresh.text, now);
    }
    if (st.justLoaded && needsPreserve(base.text, text)) vs = pushVersion(vs, base.text, now);
    st.justLoaded = false;
    vs = applyTextChange(vs, base.text, text, now);
    st.vs = vs;
    st.touched = true;
    st.record = {
      ...base,
      text,
      versions: vs.versions,
      updatedAt: now,
      convUrl: ctx.convUrl,
      convTitle: ctx.convTitle,
      contentHash: '',
    };
    await this.save(st, st.record);
  }

  private async markSent(ctx: ConversationInfo, text: string): Promise<void> {
    const st = this.drafts.get(ctx.convId);
    const rec = st?.record;
    if (!st || !rec) return;

    const now = Date.now();
    const sent: MessageRecord = { ...rec, status: 'sent', text, updatedAt: now, contentHash: '' };
    st.record = null; // the next message starts a fresh draft
    st.attachments = new Map(); // and its files are a new set
    st.touched = false;
    st.justLoaded = false;
    st.vs = initialVersionState([], now, '');
    await this.save(st, sent);
    notifyChange('sent', ctx.convId);
    bus.emit('status', { kind: 'idle' });

    if (ctx.convId === 'new') {
      const now2 = adapter.getConversation();
      if (now2.convId !== 'new') await this.relinkSent(sent.id, now2);
      else this.awaitingRealId = { id: sent.id, until: Date.now() + AWAIT_REAL_ID_MS };
    }
  }
}

export const capture = new DraftCapture();
