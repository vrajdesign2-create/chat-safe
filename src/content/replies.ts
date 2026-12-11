// Watches Claude's replies. A reply that was written while this page was open is saved once it
// has finished streaming (no streaming signal and no change for one second). Replies already on
// the page when it loaded are not saved in bulk; they are saved if the user asks for a TL;DR.
import { callDb } from '../shared/messaging';
import { DEFAULT_SETTINGS, onSettingsChanged } from '../shared/settings';
import type { MessageRecord, Settings } from '../shared/types';
import { sha256, uuid, warn } from '../shared/util';
import * as adapter from './adapter';
import { bus } from './bus';

const QUIET_MS = 1000;
const SCAN_DELAY_MS = 400;
/** Replies that appear this soon after load or navigation are old messages being drawn, not new ones. */
const BASELINE_MS = 2500;

interface Tracked {
  el: HTMLElement;
  text: string;
  /** When the reply last changed or was last seen streaming. */
  since: number;
  /** Written while this page was open (as opposed to drawn from history). */
  live: boolean;
  /** The text last announced on the bus. */
  announced: string;
  /** The text last written to storage. */
  saved: string;
  recordId: string | null;
}

class ReplyWatcher {
  private settings: Settings = DEFAULT_SETTINGS;
  private tracked = new Map<HTMLElement, Tracked>();
  private observer: MutationObserver | null = null;
  private scanTimer = 0;
  private baselineUntil = 0;
  private queue: Promise<void> = Promise.resolve();
  private dead = false;

  start(settings: Settings): void {
    this.settings = settings;
    onSettingsChanged((s) => (this.settings = s));
    this.baselineUntil = Date.now() + BASELINE_MS;

    bus.on('conversation', () => {
      this.tracked.clear();
      this.baselineUntil = Date.now() + BASELINE_MS;
      this.requestScan();
    });
    bus.on('deleted', (id) => {
      for (const t of this.tracked.values()) if (t.recordId === id) t.recordId = null;
    });

    // The callback only sets a timer, so streaming (many mutations) costs almost nothing.
    this.observer = new MutationObserver(() => this.requestScan());
    this.observer.observe(document.body ?? document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-is-streaming', 'disabled', 'aria-label'],
    });
    this.requestScan();
  }

  private requestScan(delay = SCAN_DELAY_MS): void {
    if (this.dead) return;
    window.clearTimeout(this.scanTimer);
    this.scanTimer = window.setTimeout(() => this.scan(), delay);
  }

  private scan(): void {
    const now = Date.now();
    const els = adapter.listReplyElements();
    const seen = new Set(els);
    for (const el of this.tracked.keys()) if (!seen.has(el) || !el.isConnected) this.tracked.delete(el);

    let nextCheck = Infinity;
    els.forEach((el, i) => {
      const streaming = adapter.isReplyStreaming(el, i === els.length - 1);
      let t = this.tracked.get(el);
      if (!t) {
        t = { el, text: '', since: now, live: now > this.baselineUntil, announced: '', saved: '', recordId: null };
        this.tracked.set(el, t);
      }
      if (streaming) {
        t.live = true;
        t.since = now;
        // Re-check soon: the signal may disappear without any further DOM change.
        nextCheck = Math.min(nextCheck, QUIET_MS);
        return;
      }
      // Old, settled replies in a long chat are not re-read on every scan: only new ones and the
      // last few (which can be regenerated or edited) are.
      const settled = t.announced !== '' && t.announced === t.text && i < els.length - 3;
      const text = settled ? t.text : adapter.readReplyText(el);
      if (text !== t.text) {
        // Changed after first being seen (and not just filled in): written live or regenerated.
        if (t.text !== '') t.live = true;
        t.text = text;
        t.since = now;
      }
      if (text.trim() === '') return;
      const quietFor = now - t.since;
      if (quietFor < QUIET_MS) {
        nextCheck = Math.min(nextCheck, QUIET_MS - quietFor + 20);
        return;
      }
      if (t.announced !== t.text) {
        t.announced = t.text;
        bus.emit('reply', { el, text: t.text });
        if (t.live) this.enqueue(() => this.save(t));
      }
    });
    if (nextCheck !== Infinity) this.requestScan(nextCheck);
  }

  // ---- storage ----

  private enqueue(fn: () => Promise<unknown>): void {
    this.queue = this.queue
      .then(fn)
      .then(() => undefined)
      .catch((err) => warn('could not save a reply:', err));
  }

  private allowed(convId: string): boolean {
    return !this.settings.pauseSaving && !this.settings.excludedConvIds.includes(convId);
  }

  /**
   * Makes sure a record exists for this reply's current text and returns it. Used for automatic
   * saving and when the user asks for a TL;DR on a reply that was already on the page.
   * Returns null when saving is paused for this conversation.
   */
  async save(t: Tracked): Promise<MessageRecord | null> {
    const ctx = adapter.getConversation();
    if (ctx.convId === 'new' || !this.allowed(ctx.convId)) return null;
    const text = t.text;
    if (text.trim() === '') return null;
    const hash = await sha256(text);
    const now = Date.now();

    const existing = await callDb('findReply', ctx.convId, hash);
    if (existing) {
      t.recordId = existing.id;
      t.saved = text;
      return existing;
    }
    if (t.recordId) {
      // Regenerated or edited in place: keep one record with the latest text.
      const updated = await callDb('replaceReplyText', t.recordId, text, hash, now);
      if (updated) {
        t.saved = text;
        bus.emit('saved', updated);
        return updated;
      }
      t.recordId = null; // it was deleted meanwhile
    }
    const rec: MessageRecord = {
      id: uuid(),
      convId: ctx.convId,
      convUrl: ctx.convUrl,
      convTitle: ctx.convTitle,
      role: 'assistant',
      status: 'reply',
      text,
      versions: [],
      attachmentIds: [],
      tldr: null,
      pinned: false,
      createdAt: now,
      updatedAt: now,
      contentHash: hash,
    };
    await callDb('putMessage', rec);
    t.recordId = rec.id;
    t.saved = text;
    bus.emit('saved', rec);
    return rec;
  }

  /** The saved record for a reply on the page, created if needed. */
  ensureRecord(el: HTMLElement): Promise<MessageRecord | null> {
    const t = this.tracked.get(el);
    if (!t) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      this.enqueue(async () => {
        try {
          resolve(await this.save(t));
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  /** A previously saved TL;DR for this reply text, if any. Does not create a record. */
  async findSaved(text: string): Promise<MessageRecord | null> {
    const ctx = adapter.getConversation();
    if (ctx.convId === 'new') return null;
    return (await callDb('findReply', ctx.convId, await sha256(text))) ?? null;
  }
}

export const replies = new ReplyWatcher();
