// The JSON export file: its shape and strict validation. Pure (no database, no DOM), so it is
// unit tested. Imported files are untrusted input, so every field is checked and rebuilt.
import type { MessageRecord, PurgeReason, Tldr, TldrSource, Version } from './types';

export const EXPORT_FORMAT = 'chatsafe-export';
export const EXPORT_VERSION = 1;

/** An attachment as written to the file. `data` is base64, or null when files were left out. */
export interface ExportedAttachment {
  id: string;
  messageId: string;
  name: string;
  mime: string;
  size: number;
  lastModified: number;
  thumb: string | null;
  referenceOnly: boolean;
  removedBeforeSend: boolean;
  purged: PurgeReason | null;
  createdAt: number;
  data: string | null;
}

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  exportedAt: number;
  includesFiles: boolean;
  messages: MessageRecord[];
  attachments: ExportedAttachment[];
}

export interface ParsedImport {
  messages: MessageRecord[];
  attachments: ExportedAttachment[];
  /** Entries that were dropped because they were not valid. */
  skipped: number;
}

const MAX_ID = 200;
const STATUSES = ['draft', 'sent', 'reply'] as const;
const ROLES = ['user', 'assistant'] as const;
const SOURCES: TldrSource[] = ['chrome', 'anthropic', 'extractive'];

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}
function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}
function bool(v: unknown): boolean {
  return v === true;
}
function id(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID ? v : null;
}

function cleanVersions(v: unknown): Version[] {
  if (!Array.isArray(v)) return [];
  const out: Version[] = [];
  for (const x of v) if (isObj(x) && typeof x.text === 'string') out.push({ text: x.text, at: num(x.at) });
  return out.slice(-20);
}

function cleanTldr(v: unknown): Tldr | null {
  if (!isObj(v) || typeof v.text !== 'string') return null;
  const source = SOURCES.includes(v.source as TldrSource) ? (v.source as TldrSource) : 'extractive';
  return { text: v.text, source, at: num(v.at) };
}

export function cleanMessage(v: unknown): MessageRecord | null {
  if (!isObj(v)) return null;
  const mid = id(v.id);
  if (!mid || typeof v.text !== 'string') return null;
  const status = (STATUSES as readonly unknown[]).includes(v.status) ? (v.status as MessageRecord['status']) : null;
  const role = (ROLES as readonly unknown[]).includes(v.role) ? (v.role as MessageRecord['role']) : null;
  if (!status || !role) return null;
  const created = num(v.createdAt, Date.now());
  return {
    id: mid,
    convId: str(v.convId, 'new') || 'new',
    convUrl: str(v.convUrl),
    convTitle: str(v.convTitle, 'Untitled chat'),
    role,
    status,
    text: v.text,
    versions: cleanVersions(v.versions),
    attachmentIds: Array.isArray(v.attachmentIds)
      ? v.attachmentIds.map(id).filter((x): x is string => x !== null)
      : [],
    tldr: cleanTldr(v.tldr),
    pinned: bool(v.pinned),
    createdAt: created,
    updatedAt: num(v.updatedAt, created),
    contentHash: '', // recomputed on save, never trusted from a file
  };
}

export function cleanAttachment(v: unknown): ExportedAttachment | null {
  if (!isObj(v)) return null;
  const aid = id(v.id);
  const mid = id(v.messageId);
  if (!aid || !mid) return null;
  const thumb = typeof v.thumb === 'string' && v.thumb.startsWith('data:image/') ? v.thumb : null;
  const purged = v.purged === 'age' || v.purged === 'size' ? v.purged : null;
  const data = typeof v.data === 'string' && /^[A-Za-z0-9+/=]*$/.test(v.data) ? v.data : null;
  return {
    id: aid,
    messageId: mid,
    name: str(v.name, 'file'),
    mime: str(v.mime),
    size: Math.max(0, num(v.size)),
    lastModified: num(v.lastModified),
    thumb,
    referenceOnly: bool(v.referenceOnly),
    removedBeforeSend: bool(v.removedBeforeSend),
    purged,
    createdAt: num(v.createdAt),
    data,
  };
}

export class ImportError extends Error {}

/** Parses and validates an export file's text. Throws ImportError for a file that is not ours. */
export function parseExport(text: string): ParsedImport {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ImportError('This file is not valid JSON.');
  }
  if (!isObj(raw) || raw.format !== EXPORT_FORMAT) {
    throw new ImportError('This is not a ChatSafe export file.');
  }
  if (typeof raw.version !== 'number' || raw.version > EXPORT_VERSION) {
    throw new ImportError('This export was made by a newer version of ChatSafe. Update the extension first.');
  }
  if (!Array.isArray(raw.messages)) throw new ImportError('The file has no message list.');

  let skipped = 0;
  const messages: MessageRecord[] = [];
  const seen = new Set<string>();
  for (const m of raw.messages) {
    const clean = cleanMessage(m);
    if (!clean || seen.has(clean.id)) {
      skipped += 1;
      continue;
    }
    seen.add(clean.id);
    messages.push(clean);
  }
  const attachments: ExportedAttachment[] = [];
  if (Array.isArray(raw.attachments)) {
    for (const a of raw.attachments) {
      const clean = cleanAttachment(a);
      if (!clean || !seen.has(clean.messageId)) {
        skipped += 1;
        continue;
      }
      attachments.push(clean);
    }
  }
  return { messages, attachments, skipped };
}

/** Decides what to do with an imported message given what is already stored. */
export type MergeDecision = 'add' | 'replace' | 'skip-older' | 'skip-duplicate';

export function decideMerge(
  incoming: MessageRecord,
  existingById: MessageRecord | undefined,
  sameContent: MessageRecord | undefined,
): MergeDecision {
  if (existingById) return incoming.updatedAt > existingById.updatedAt ? 'replace' : 'skip-older';
  if (sameContent) return 'skip-duplicate';
  return 'add';
}
