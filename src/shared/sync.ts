// Keeps several open claude.ai tabs (and the settings page) in step. A small "tick" is written to
// chrome.storage.local; every other context hears it through storage.onChanged. The tick holds no
// message text, and unlike BroadcastChannel it is invisible to page scripts.
import { uuid } from './util';

const KEY = 'syncTick';
const THROTTLE_MS = 600;

/** Identifies this page, so a context ignores its own ticks. */
const ORIGIN = uuid();

export type SyncKind =
  /** Something was saved, edited, pinned or deleted. */
  | 'changed'
  /** A draft became a sent message: other tabs must drop their cached draft for that chat. */
  | 'sent';

export interface SyncTick {
  origin: string;
  kind: SyncKind;
  convId: string;
  at: number;
  seq: number;
}

let seq = 0;
let pending: { kind: SyncKind; convId: string } | null = null;
let timer = 0;

async function write(kind: SyncKind, convId: string): Promise<void> {
  const tick: SyncTick = { origin: ORIGIN, kind, convId, at: Date.now(), seq: seq++ };
  try {
    await chrome.storage.local.set({ [KEY]: tick });
  } catch {
    // Sync is best effort: a failed tick must never break saving.
  }
}

/** Announces a change. "changed" ticks are coalesced; "sent" goes out at once. */
export function notifyChange(kind: SyncKind = 'changed', convId = ''): void {
  if (kind === 'sent') {
    void write(kind, convId);
    return;
  }
  pending = { kind, convId };
  if (timer) return;
  timer = window.setTimeout(() => {
    timer = 0;
    const p = pending;
    pending = null;
    if (p) void write(p.kind, p.convId);
  }, THROTTLE_MS);
}

/** Calls cb for ticks written by other tabs or pages, never for this one's own. */
export function onRemoteChange(cb: (tick: SyncTick) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[KEY]) return;
    const tick = changes[KEY].newValue as SyncTick | undefined;
    if (!tick || tick.origin === ORIGIN) return;
    cb(tick);
  });
}
