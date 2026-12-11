// IndexedDB layer. This module runs in EXTENSION contexts only (service worker, options page).
// Content scripts must go through shared/messaging.ts so the data lives in the extension origin,
// not in claude.ai's origin where page scripts could read it and "clear site data" would erase it.
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DAY_MS, planCleanup } from './cleanup-plan';
import type { AttachmentMeta, AttachmentRecord, CleanupLog, MessageRecord, Status, Tldr } from './types';
import { matchesWords, searchWords } from './search';
import { sha256 } from './util';

interface ChatSafeDB extends DBSchema {
  messages: {
    key: string;
    value: MessageRecord;
    indexes: {
      convId: string;
      updatedAt: number;
      contentHash: string;
      convId_status: [string, string];
    };
  };
  attachments: {
    key: string;
    value: AttachmentRecord;
    indexes: {
      messageId: string;
      createdAt: number;
    };
  };
}

const DB_NAME = 'chatsafe';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<ChatSafeDB>> | null = null;

export function getDb(): Promise<IDBPDatabase<ChatSafeDB>> {
  if (!dbPromise) {
    dbPromise = openDB<ChatSafeDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        const messages = db.createObjectStore('messages', { keyPath: 'id' });
        messages.createIndex('convId', 'convId');
        messages.createIndex('updatedAt', 'updatedAt');
        messages.createIndex('contentHash', 'contentHash');
        messages.createIndex('convId_status', ['convId', 'status']);

        const attachments = db.createObjectStore('attachments', { keyPath: 'id' });
        attachments.createIndex('messageId', 'messageId');
        attachments.createIndex('createdAt', 'createdAt');
      },
      terminated() {
        dbPromise = null;
      },
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

// ---- messages ----

/**
 * Saves a message. If contentHash is empty it is computed here from the text, so callers on the
 * hot path (content script flushing during page unload) never wait on async hashing.
 */
export async function putMessage(message: MessageRecord): Promise<void> {
  const contentHash = message.contentHash || (await sha256(message.text));
  const db = await getDb();
  await db.put('messages', { ...message, contentHash });
}

export async function getMessage(id: string): Promise<MessageRecord | undefined> {
  const db = await getDb();
  return db.get('messages', id);
}

/** The most recently updated draft for a conversation, if any. */
export async function getLatestDraft(convId: string): Promise<MessageRecord | undefined> {
  const db = await getDb();
  const drafts = await db.getAllFromIndex('messages', 'convId_status', [convId, 'draft']);
  return drafts.sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

export async function findByHash(contentHash: string): Promise<MessageRecord[]> {
  const db = await getDb();
  return db.getAllFromIndex('messages', 'contentHash', contentHash);
}

/** A saved reply in this conversation with exactly this text (by hash), if any. */
export async function findReply(convId: string, contentHash: string): Promise<MessageRecord | undefined> {
  const found = await findByHash(contentHash);
  return found.find((m) => m.status === 'reply' && m.convId === convId);
}

/**
 * Sets or clears the summary on a message. Read and write happen in one transaction, so a
 * summary arriving while the reply is being re-saved never overwrites newer fields.
 */
export async function setTldr(id: string, tldr: Tldr | null): Promise<MessageRecord | null> {
  const db = await getDb();
  const tx = db.transaction('messages', 'readwrite');
  const rec = await tx.store.get(id);
  if (!rec) {
    await tx.done;
    return null;
  }
  const next = { ...rec, tldr };
  await tx.store.put(next);
  await tx.done;
  return next;
}

/** A reply was regenerated or edited in place: keep the record, replace its text, drop the old summary. */
export async function replaceReplyText(
  id: string,
  text: string,
  contentHash: string,
  now: number,
): Promise<MessageRecord | null> {
  const db = await getDb();
  const tx = db.transaction('messages', 'readwrite');
  const rec = await tx.store.get(id);
  if (!rec) {
    await tx.done;
    return null;
  }
  const next = { ...rec, text, contentHash, tldr: null, updatedAt: now };
  await tx.store.put(next);
  await tx.done;
  return next;
}

export interface ListQuery {
  status?: Status;
  convId?: string;
  pinnedOnly?: boolean;
  /** Only items with updatedAt strictly below this. Pass the previous page's nextBefore. */
  before?: number;
  /** Only items updated at or after / at or before these times (ms). */
  from?: number;
  to?: number;
  /** Substring search (case-insensitive, every word must appear) in text, TL;DR, title and file names. */
  search?: string;
  limit?: number;
}

export interface ListResult {
  items: MessageRecord[];
  /** Pass as `before` to get the next page. Null when there are no more items. */
  nextBefore: number | null;
}

/** The words of a search box entry, lowercased. Empty when there is nothing to search for. */
const NL = String.fromCharCode(10);

/** Newest first, paginated by updatedAt. */
export async function listMessages(query: ListQuery = {}): Promise<ListResult> {
  const limit = query.limit ?? 50;
  const db = await getDb();
  const words = searchWords(query.search);

  // Key range on updatedAt from the date filters and the paging cursor.
  let upper: number | undefined;
  let upperOpen = false;
  if (query.to !== undefined) upper = query.to;
  if (query.before !== undefined && (upper === undefined || query.before <= upper)) {
    upper = query.before;
    upperOpen = true;
  }
  const lower = query.from;
  let range: IDBKeyRange | undefined;
  if (lower !== undefined && upper !== undefined) range = lower > upper ? undefined : IDBKeyRange.bound(lower, upper, false, upperOpen);
  else if (lower !== undefined) range = IDBKeyRange.lowerBound(lower);
  else if (upper !== undefined) range = IDBKeyRange.upperBound(upper, upperOpen);
  if (lower !== undefined && upper !== undefined && lower > upper) return { items: [], nextBefore: null };

  const tx = db.transaction(['messages', 'attachments']);
  const attachmentStore = tx.objectStore('attachments').index('messageId');
  const items: MessageRecord[] = [];
  let hasMore = false;

  let cursor = await tx.objectStore('messages').index('updatedAt').openCursor(range, 'prev');
  while (cursor) {
    const m = cursor.value;
    let matches =
      (!query.status || m.status === query.status) &&
      (!query.convId || m.convId === query.convId) &&
      (!query.pinnedOnly || m.pinned);
    if (matches && words.length > 0) {
      let haystack = [m.text, m.tldr?.text ?? '', m.convTitle].join(NL);
      if (!matchesWords(haystack, words) && m.attachmentIds.length > 0) {
        const files = await attachmentStore.getAll(IDBKeyRange.only(m.id));
        haystack += NL + files.map((f) => f.name).join(NL);
      }
      matches = matchesWords(haystack, words);
    }
    if (matches) {
      if (items.length === limit) {
        hasMore = true;
        break;
      }
      items.push(m);
    }
    cursor = await cursor.continue();
  }

  const last = items[items.length - 1];
  return { items, nextBefore: hasMore && last ? last.updatedAt : null };
}

/** Pins or unpins a message. Pinned messages are exempt from cleanup. Does not change updatedAt. */
export async function setPinned(id: string, pinned: boolean): Promise<MessageRecord | null> {
  const db = await getDb();
  const tx = db.transaction('messages', 'readwrite');
  const rec = await tx.store.get(id);
  if (!rec) {
    await tx.done;
    return null;
  }
  const next = { ...rec, pinned };
  await tx.store.put(next);
  await tx.done;
  return next;
}

/** Deletes a message and all of its attachments in one transaction. */
export async function deleteMessage(id: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['messages', 'attachments'], 'readwrite');
  const keys = await tx.objectStore('attachments').index('messageId').getAllKeys(id);
  await Promise.all([
    ...keys.map((k) => tx.objectStore('attachments').delete(k)),
    tx.objectStore('messages').delete(id),
    tx.done,
  ]);
}

// ---- attachments ----

/** Full record including the bytes. Extension contexts only: a Blob cannot cross messaging. */
export async function putAttachment(attachment: AttachmentRecord): Promise<void> {
  const db = await getDb();
  await db.put('attachments', attachment);
}

/** Full record including the bytes. Extension contexts only. */
export async function getAttachment(id: string): Promise<AttachmentRecord | undefined> {
  const db = await getDb();
  return db.get('attachments', id);
}

export function toMeta(a: AttachmentRecord): AttachmentMeta {
  const { blob, ...rest } = a;
  return { ...rest, hasBlob: blob !== null };
}

/** Attachment details without the bytes. Unknown ids are skipped. */
export async function getAttachmentMetas(ids: string[]): Promise<AttachmentMeta[]> {
  const db = await getDb();
  const records = await Promise.all(ids.map((id) => db.get('attachments', id)));
  return records.filter((r): r is AttachmentRecord => r !== undefined).map(toMeta);
}

/** Saves an attachment that has no bytes (reference-only). */
export async function putAttachmentMeta(meta: Omit<AttachmentRecord, 'blob'>): Promise<void> {
  const db = await getDb();
  await db.put('attachments', { ...meta, blob: null });
}

/** Marks attachments as removed from, or put back into, the composer before sending. */
export async function setAttachmentRemoved(ids: string[], removed: boolean): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('attachments', 'readwrite');
  for (const id of ids) {
    const rec = await tx.store.get(id);
    if (rec && rec.removedBeforeSend !== removed) await tx.store.put({ ...rec, removedBeforeSend: removed });
  }
  await tx.done;
}

export async function deleteAttachment(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('attachments', id);
}

// ---- stats and maintenance ----

export interface Stats {
  messageCount: number;
  attachmentCount: number;
  /** Bytes of files actually stored. Purged and reference-only attachments count as zero. */
  attachmentBytes: number;
}

export async function getStats(): Promise<Stats> {
  const db = await getDb();
  const messageCount = await db.count('messages');
  let attachmentCount = 0;
  let attachmentBytes = 0;
  let cursor = await db.transaction('attachments').store.openCursor();
  while (cursor) {
    attachmentCount += 1;
    attachmentBytes += cursor.value.blob ? cursor.value.size : 0;
    cursor = await cursor.continue();
  }
  return { messageCount, attachmentCount, attachmentBytes };
}

export async function clearAll(): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['messages', 'attachments'], 'readwrite');
  await Promise.all([tx.objectStore('messages').clear(), tx.objectStore('attachments').clear(), tx.done]);
}

// ---- retention ----

export interface CleanupOptions {
  attachmentDays: number;
  attachmentMaxBytes: number;
  /** Null keeps message text forever. */
  textDays: number | null;
  now: number;
}

export type CleanupSummary = Omit<CleanupLog, 'at' | 'trigger'>;

/**
 * Applies the retention rules: optional text pruning, then attachment age and size limits (see
 * cleanup-plan.ts). Purging keeps the attachment's name and thumbnail but deletes its bytes.
 * Pinned messages and their files are never touched.
 */
export async function runCleanup(opts: CleanupOptions): Promise<CleanupSummary> {
  const db = await getDb();

  const pinned = new Set<string>();
  const staleMessages: string[] = [];
  const textCutoff = opts.textDays === null ? null : opts.now - opts.textDays * DAY_MS;
  let mc = await db.transaction('messages').store.openCursor();
  while (mc) {
    const m = mc.value;
    if (m.pinned) pinned.add(m.id);
    else if (textCutoff !== null && m.updatedAt < textCutoff) staleMessages.push(m.id);
    mc = await mc.continue();
  }
  for (const id of staleMessages) await deleteMessage(id);

  const all = await db.getAll('attachments');
  const plan = planCleanup({
    attachments: all.map((a) => ({
      id: a.id,
      messageId: a.messageId,
      createdAt: a.createdAt,
      size: a.size,
      hasBlob: a.blob !== null,
    })),
    pinnedMessageIds: pinned,
    now: opts.now,
    maxAgeDays: opts.attachmentDays,
    maxBytes: opts.attachmentMaxBytes,
  });

  const byId = new Map(all.map((a) => [a.id, a]));
  const tx = db.transaction('attachments', 'readwrite');
  for (const item of plan.purge) {
    const rec = byId.get(item.id);
    if (rec) await tx.store.put({ ...rec, blob: null, purged: item.reason });
  }
  await tx.done;

  return {
    purgedCount: plan.purge.length,
    purgedBytes: plan.purge.reduce((sum, p) => sum + p.size, 0),
    byAge: plan.purge.filter((p) => p.reason === 'age').length,
    bySize: plan.purge.filter((p) => p.reason === 'size').length,
    deletedMessages: staleMessages.length,
    unresolvedOverCap: plan.unresolvedOverCap,
    capBytes: opts.attachmentMaxBytes,
    attachmentDays: opts.attachmentDays,
  };
}

/** Total bytes of stored files. Cheaper than getStats when only the size is needed. */
export async function getStoredBytes(): Promise<number> {
  return (await getStats()).attachmentBytes;
}

/** Everything the content script is allowed to call through messaging. JSON-safe only. */
export const dbApi = {
  putMessage,
  getMessage,
  getLatestDraft,
  findByHash,
  findReply,
  setTldr,
  setPinned,
  replaceReplyText,
  listMessages,
  deleteMessage,
  getAttachmentMetas,
  putAttachmentMeta,
  setAttachmentRemoved,
  deleteAttachment,
  getStats,
  clearAll,
};

export type DbApi = typeof dbApi;
