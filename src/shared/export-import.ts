// Export and import against the database. Extension pages only (it reads file bytes directly).
import { base64ToBytes, bytesToBase64 } from './b64';
import { getAttachment, getDb, getMessage, putAttachment, putMessage } from './db';
import {
  decideMerge,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  parseExport,
  type ExportedAttachment,
} from './export-format';
import { sha256 } from './util';

export interface ExportSummary {
  blob: Blob;
  messages: number;
  files: number;
}

/** Builds the export as a Blob from string pieces, so no single giant string is held in memory. */
export async function buildExport(includeFiles: boolean): Promise<ExportSummary> {
  const db = await getDb();
  const messages = await db.getAll('messages');
  const parts: BlobPart[] = [
    `{"format":"${EXPORT_FORMAT}","version":${EXPORT_VERSION},"exportedAt":${Date.now()},"includesFiles":${includeFiles},`,
    `"messages":${JSON.stringify(messages)},"attachments":[`,
  ];
  const keys = await db.getAllKeys('attachments');
  let first = true;
  let files = 0;
  for (const key of keys) {
    const rec = await getAttachment(key);
    if (!rec) continue;
    const { blob, ...meta } = rec;
    let data: string | null = null;
    if (includeFiles && blob) {
      data = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      files += 1;
    }
    const entry: ExportedAttachment = { ...meta, data };
    parts.push((first ? '' : ',') + JSON.stringify(entry));
    first = false;
  }
  parts.push(']}');
  return { blob: new Blob(parts, { type: 'application/json' }), messages: messages.length, files };
}

export interface ImportSummary {
  added: number;
  replaced: number;
  unchanged: number;
  duplicates: number;
  files: number;
  skipped: number;
}

/** Merges a file into the database: newer wins by id, identical content in the same chat is skipped. */
export async function importExport(text: string): Promise<ImportSummary> {
  const parsed = parseExport(text);
  const summary: ImportSummary = { added: 0, replaced: 0, unchanged: 0, duplicates: 0, files: 0, skipped: parsed.skipped };
  const db = await getDb();
  const accepted = new Set<string>();

  for (const incoming of parsed.messages) {
    const hash = await sha256(incoming.text);
    const byId = await getMessage(incoming.id);
    const sameHash = await db.getAllFromIndex('messages', 'contentHash', hash);
    const sameContent = sameHash.find((m) => m.convId === incoming.convId && m.status === incoming.status);
    const decision = decideMerge(incoming, byId, sameContent);
    if (decision === 'skip-older') summary.unchanged += 1;
    else if (decision === 'skip-duplicate') summary.duplicates += 1;
    else {
      // Keep a pin the user set here, and never let an import unpin by accident.
      await putMessage({ ...incoming, contentHash: hash, pinned: incoming.pinned || (byId?.pinned ?? false) });
      accepted.add(incoming.id);
      if (decision === 'add') summary.added += 1;
      else summary.replaced += 1;
    }
  }

  for (const a of parsed.attachments) {
    if (!accepted.has(a.messageId) || (await getAttachment(a.id))) continue;
    const { data, ...meta } = a;
    let blob: Blob | null = null;
    if (data !== null && !a.referenceOnly && a.purged === null) {
      blob = new Blob([base64ToBytes(data) as BlobPart], { type: a.mime });
      summary.files += 1;
    }
    await putAttachment({ ...meta, blob });
  }
  return summary;
}
