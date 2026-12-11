// Typed bridge from content scripts to the database in the service worker.
// Only type imports from db.ts here, so idb is not bundled into the content script.
import { base64ToBytes, bytesToBase64 } from './b64';
import type { DbApi } from './db';
import type { AttachmentMeta, AttachmentRecord, TldrFormat } from './types';

export const NS = 'chatsafe';

/**
 * chrome.runtime.sendMessage serializes with JSON in Chrome, so a File or Blob cannot be passed
 * directly. Files travel as base64 chunks of this many raw bytes (about 4 MB encoded each),
 * far below the 64 MiB message limit, and the service worker reassembles them.
 */
export const CHUNK_BYTES = 3 * 1024 * 1024;

export interface DbRequest {
  ns: typeof NS;
  kind: 'db';
  fn: keyof DbApi;
  args: unknown[];
}

export interface PingRequest {
  ns: typeof NS;
  kind: 'ping';
}

export type AttachmentUploadMeta = Omit<AttachmentRecord, 'blob'>;

export interface AttPutRequest {
  ns: typeof NS;
  kind: 'att-put';
  meta: AttachmentUploadMeta;
  index: number;
  total: number;
  /** Base64 of this chunk's bytes. */
  data: string;
}

export interface AttGetRequest {
  ns: typeof NS;
  kind: 'att-get';
  id: string;
  index: number;
}

export interface AttGetValue {
  meta: AttachmentMeta;
  total: number;
  data: string;
}

/** Sent by the service worker to the active claude.ai tab when the keyboard shortcut is pressed. */
export interface PanelMessage {
  ns: typeof NS;
  kind: 'toggle-panel';
}

export function isPanelMessage(m: unknown): m is PanelMessage {
  return typeof m === 'object' && m !== null && (m as { ns?: unknown }).ns === NS && (m as { kind?: unknown }).kind === 'toggle-panel';
}

/** Ask the service worker to summarize with the Anthropic API. The key never leaves the worker. */
export interface SummarizeRequest {
  ns: typeof NS;
  kind: 'summarize';
  text: string;
  format: TldrFormat;
}

export type Request = DbRequest | PingRequest | AttPutRequest | AttGetRequest | SummarizeRequest;

export type Response<T = unknown> =
  | { ok: true; value: T }
  | { ok: false; error: { name: string; message: string } };

export class RemoteError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

async function send<T>(req: Request): Promise<T> {
  const res = await chrome.runtime.sendMessage<Response<T>>(req);
  if (!res) throw new RemoteError('NoResponse', 'No response from the ChatSafe service worker');
  if (!res.ok) throw new RemoteError(res.error.name, res.error.message);
  return res.value;
}

/** Call a database function in the service worker. */
export async function callDb<K extends keyof DbApi>(
  fn: K,
  ...args: Parameters<DbApi[K]>
): Promise<Awaited<ReturnType<DbApi[K]>>> {
  return send<Awaited<ReturnType<DbApi[K]>>>({ ns: NS, kind: 'db', fn, args });
}

export async function ping(): Promise<boolean> {
  try {
    await send<'pong'>({ ns: NS, kind: 'ping' });
    return true;
  } catch {
    return false;
  }
}

/** One Anthropic API summary of text that already fits in a single request. */
export async function summarizeRemote(text: string, format: TldrFormat): Promise<string> {
  return send<string>({ ns: NS, kind: 'summarize', text, format });
}

/** Stores a file's bytes plus its details. Chunks are sent one at a time, in order. */
export async function putAttachmentFile(file: Blob, meta: AttachmentUploadMeta): Promise<void> {
  const total = Math.max(1, Math.ceil(file.size / CHUNK_BYTES));
  for (let index = 0; index < total; index++) {
    const slice = file.slice(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES);
    const data = bytesToBase64(new Uint8Array(await slice.arrayBuffer()));
    await send<{ done: boolean }>({ ns: NS, kind: 'att-put', meta, index, total, data });
  }
}

/** Fetches a stored file back as a File, or null when its bytes are gone (purged or reference-only). */
export async function getAttachmentFile(id: string): Promise<File | null> {
  const parts: Uint8Array[] = [];
  let meta: AttachmentMeta | null = null;
  let total = 1;
  for (let index = 0; index < total; index++) {
    const part = await send<AttGetValue | null>({ ns: NS, kind: 'att-get', id, index });
    if (!part) return null;
    meta = part.meta;
    total = part.total;
    parts.push(base64ToBytes(part.data));
  }
  if (!meta) return null;
  return new File(parts as BlobPart[], meta.name, { type: meta.mime, lastModified: meta.lastModified });
}
