export type Role = 'user' | 'assistant';
export type Status = 'draft' | 'sent' | 'reply';
export type TldrSource = 'chrome' | 'anthropic' | 'extractive';

export interface Version {
  text: string;
  at: number;
}

export interface Tldr {
  text: string;
  source: TldrSource;
  at: number;
}

export interface MessageRecord {
  id: string;
  /** Conversation id from the URL, or "new" for an unsent new chat. */
  convId: string;
  convUrl: string;
  convTitle: string;
  role: Role;
  status: Status;
  /** Exact plain text, line breaks preserved. Never trimmed. */
  text: string;
  /** Snapshots of a draft, oldest first, max 20. */
  versions: Version[];
  attachmentIds: string[];
  tldr: Tldr | null;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
  contentHash: string;
}

/** Why a stored file's bytes were deleted by cleanup. */
export type PurgeReason = 'age' | 'size';

export interface AttachmentRecord {
  id: string;
  messageId: string;
  name: string;
  mime: string;
  size: number;
  lastModified: number;
  /** Null for "reference only" attachments and for files whose bytes cleanup removed. */
  blob: Blob | null;
  /** Small preview (data URL) for images, generated when the file was captured. */
  thumb: string | null;
  /** Added from Drive, a connector or a project: only the name is known. */
  referenceOnly: boolean;
  /** The user took it out of the composer before sending. Our copy is kept anyway. */
  removedBeforeSend: boolean;
  purged: PurgeReason | null;
  createdAt: number;
}

/** An attachment without its bytes, safe to send through extension messaging. */
export type AttachmentMeta = Omit<AttachmentRecord, 'blob'> & { hasBlob: boolean };

export interface CleanupLog {
  at: number;
  trigger: 'daily' | 'cap' | 'manual';
  purgedCount: number;
  purgedBytes: number;
  byAge: number;
  bySize: number;
  deletedMessages: number;
  /** Still over the size cap because the remaining files belong to pinned items. */
  unresolvedOverCap: boolean;
  capBytes: number;
  attachmentDays: number;
}

export type SendGuardMode = 'inline' | 'swap' | 'off';
export type TldrMode = 'click' | 'auto';
export type TldrEngine = 'auto' | 'chrome' | 'anthropic' | 'extractive';
export type TldrFormat = 'bullets' | 'short';

export interface Settings {
  sendGuard: SendGuardMode;
  confirmTimeoutSec: number;
  confirmOnSendButton: boolean;
  smartConfirm: boolean;
  smartConfirmMinChars: number;

  tldrMode: TldrMode;
  tldrEngine: TldrEngine;
  tldrFormat: TldrFormat;
  tldrMinChars: number;
  /** Stored unencrypted in chrome.storage.local. Wired up in phase 5. */
  anthropicApiKey: string;
  anthropicModel: string;

  /** Null keeps text forever. */
  textRetentionDays: number | null;
  attachmentRetentionDays: number;
  attachmentMaxMB: number;

  pauseSaving: boolean;
  /** Conversation ids where saving is paused. */
  excludedConvIds: string[];
}
