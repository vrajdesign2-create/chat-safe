// Pure planning for attachment cleanup (spec section 9). No storage access, so it is unit tested.
import type { PurgeReason } from './types';

export const DAY_MS = 86_400_000;

export interface AttachmentCandidate {
  id: string;
  messageId: string;
  createdAt: number;
  size: number;
  /** False for reference-only attachments and ones already purged. */
  hasBlob: boolean;
}

export interface PlanInput {
  attachments: AttachmentCandidate[];
  /** Messages whose attachments must never be removed automatically. */
  pinnedMessageIds: Set<string>;
  now: number;
  maxAgeDays: number;
  maxBytes: number;
}

export interface PurgeItem {
  id: string;
  size: number;
  reason: PurgeReason;
}

export interface Plan {
  purge: PurgeItem[];
  bytesBefore: number;
  bytesAfter: number;
  /** Still above maxBytes after removing everything allowed (the rest is pinned). */
  unresolvedOverCap: boolean;
}

/**
 * 1. Files older than maxAgeDays go (unless pinned).
 * 2. If the total is still above maxBytes, the oldest unpinned files go first until it fits.
 * Pinned files count toward the total but are never removed.
 */
export function planCleanup(input: PlanInput): Plan {
  const stored = input.attachments.filter((a) => a.hasBlob);
  const bytesBefore = stored.reduce((sum, a) => sum + a.size, 0);
  const purge: PurgeItem[] = [];
  const gone = new Set<string>();
  let total = bytesBefore;

  const cutoff = input.now - input.maxAgeDays * DAY_MS;
  for (const a of stored) {
    if (input.pinnedMessageIds.has(a.messageId)) continue;
    if (a.createdAt < cutoff) {
      purge.push({ id: a.id, size: a.size, reason: 'age' });
      gone.add(a.id);
      total -= a.size;
    }
  }

  if (total > input.maxBytes) {
    const oldestFirst = stored
      .filter((a) => !gone.has(a.id) && !input.pinnedMessageIds.has(a.messageId))
      .sort((x, y) => x.createdAt - y.createdAt);
    for (const a of oldestFirst) {
      if (total <= input.maxBytes) break;
      purge.push({ id: a.id, size: a.size, reason: 'size' });
      total -= a.size;
    }
  }

  return { purge, bytesBefore, bytesAfter: total, unresolvedOverCap: total > input.maxBytes };
}
