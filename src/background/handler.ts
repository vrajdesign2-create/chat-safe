// Request handling shared by the service worker and the test harness, so tests run the real code.
import { API_ORIGIN, summarizeWithAnthropic } from '../shared/anthropic';
import { base64ToBytes, bytesToBase64 } from '../shared/b64';
import { dbApi, getAttachment, getStoredBytes, putAttachment, runCleanup, toMeta } from '../shared/db';
import {
  CHUNK_BYTES,
  NS,
  type AttGetValue,
  type Request,
  type Response,
} from '../shared/messaging';
import { getSettings } from '../shared/settings';
import type { CleanupLog } from '../shared/types';
import { LOG_PREFIX } from '../shared/util';

const MB = 1024 * 1024;

/** Chunks of in-progress uploads, kept in memory until the last chunk arrives. */
const uploads = new Map<string, { parts: Blob[]; next: number }>();

/** Applies the retention rules and records what was removed, so settings can show it. */
export async function runCleanupAndLog(trigger: CleanupLog['trigger']): Promise<CleanupLog> {
  const s = await getSettings();
  const summary = await runCleanup({
    attachmentDays: s.attachmentRetentionDays,
    attachmentMaxBytes: s.attachmentMaxMB * MB,
    textDays: s.textRetentionDays,
    now: Date.now(),
  });
  const log: CleanupLog = { ...summary, at: Date.now(), trigger };
  const noteworthy = summary.purgedCount > 0 || summary.deletedMessages > 0 || summary.unresolvedOverCap;
  if (noteworthy || trigger === 'manual') await chrome.storage.local.set({ cleanupLog: log });
  return log;
}

async function enforceCap(): Promise<void> {
  const s = await getSettings();
  if ((await getStoredBytes()) > s.attachmentMaxMB * MB) await runCleanupAndLog('cap');
}

function fail(err: unknown): Response {
  const e = err instanceof Error ? err : new Error(String(err));
  return { ok: false, error: { name: e.name, message: e.message } };
}

export async function handleRequest(req: Request): Promise<Response> {
  try {
    switch (req.kind) {
      case 'ping':
        return { ok: true, value: 'pong' };

      case 'db': {
        if (!Object.hasOwn(dbApi, req.fn)) return fail(new Error(`Unknown db function: ${String(req.fn)}`));
        const fn = dbApi[req.fn] as (...args: unknown[]) => Promise<unknown>;
        return { ok: true, value: await fn(...req.args) };
      }

      case 'att-put': {
        const { meta, index, total, data } = req;
        if (index === 0) uploads.set(meta.id, { parts: [], next: 0 });
        const upload = uploads.get(meta.id);
        if (!upload || upload.next !== index) {
          uploads.delete(meta.id);
          return fail(new Error('Attachment upload arrived out of order'));
        }
        upload.parts.push(new Blob([base64ToBytes(data) as BlobPart]));
        upload.next += 1;
        if (upload.next < total) return { ok: true, value: { done: false } };

        uploads.delete(meta.id);
        const blob = new Blob(upload.parts, { type: meta.mime });
        if (blob.size !== meta.size) {
          return fail(new Error(`Attachment size mismatch (${blob.size} of ${meta.size} bytes)`));
        }
        await putAttachment({ ...meta, blob });
        await enforceCap();
        return { ok: true, value: { done: true } };
      }

      case 'summarize': {
        const s = await getSettings();
        // Defense in depth: reply text leaves the machine only when the user chose this engine.
        if (s.tldrEngine !== 'auto' && s.tldrEngine !== 'anthropic') {
          return fail(new Error('The Anthropic engine is not enabled in ChatSafe settings.'));
        }
        if (s.anthropicApiKey.trim() === '') return fail(new Error('No Anthropic API key is saved in ChatSafe settings.'));
        const allowed = await chrome.permissions?.contains({ origins: [API_ORIGIN] });
        if (allowed === false) {
          return fail(
            new Error('ChatSafe has no permission to call api.anthropic.com. Open ChatSafe settings and save the key again.'),
          );
        }
        const text = await summarizeWithAnthropic({
          apiKey: s.anthropicApiKey.trim(),
          model: s.anthropicModel.trim() || 'claude-haiku-5-5',
          text: req.text,
          format: req.format,
        });
        return { ok: true, value: text };
      }

      case 'att-get': {
        const rec = await getAttachment(req.id);
        if (!rec?.blob) return { ok: true, value: null };
        const total = Math.max(1, Math.ceil(rec.blob.size / CHUNK_BYTES));
        const slice = rec.blob.slice(req.index * CHUNK_BYTES, (req.index + 1) * CHUNK_BYTES);
        const value: AttGetValue = {
          meta: toMeta(rec),
          total,
          data: bytesToBase64(new Uint8Array(await slice.arrayBuffer())),
        };
        return { ok: true, value };
      }
    }
  } catch (err) {
    console.warn(LOG_PREFIX, 'request failed', err);
    return fail(err);
  }
}

export function isOurRequest(message: unknown): message is Request {
  return typeof message === 'object' && message !== null && (message as { ns?: unknown }).ns === NS;
}
