export const LOG_PREFIX = '[ChatSafe]';

export function log(...args: unknown[]): void {
  console.log(LOG_PREFIX, ...args);
}

export function warn(...args: unknown[]): void {
  console.warn(LOG_PREFIX, ...args);
}

export function uuid(): string {
  return crypto.randomUUID();
}

/** SHA-256 hex of a string. Used for dedupe, so it must be stable. */
export async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isQuotaError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'QuotaExceededError';
}
