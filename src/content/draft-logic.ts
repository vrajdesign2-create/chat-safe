// Pure version-snapshot rules for drafts (spec 5.2). No DOM, no storage, so it is unit tested.
import type { Version } from '../shared/types';

export const MAX_VERSIONS = 20;
export const SNAPSHOT_INTERVAL_MS = 30_000;

export interface VersionState {
  versions: Version[];
  lastSnapshotAt: number;
  lastSnapshotText: string;
}

const isBlank = (s: string): boolean => s.trim() === '';

/** Appends a snapshot. Skips blank text and exact repeats of the newest version. Caps at MAX_VERSIONS. */
export function pushVersion(state: VersionState, text: string, now: number): VersionState {
  if (isBlank(text)) return state;
  const last = state.versions[state.versions.length - 1];
  if (last && last.text === text) {
    return { ...state, lastSnapshotAt: now, lastSnapshotText: text };
  }
  const versions = [...state.versions, { text, at: now }].slice(-MAX_VERSIONS);
  return { versions, lastSnapshotAt: now, lastSnapshotText: text };
}

/**
 * Decides whether a text change should create a snapshot.
 * - Composer cleared: keep the text that was there.
 * - Big delete (new text shorter than half): keep the text from before the delete.
 * - 30 s since the last snapshot and the text changed: checkpoint the current text.
 */
export function applyTextChange(
  state: VersionState,
  prevText: string,
  nextText: string,
  now: number,
): VersionState {
  if (nextText === prevText) return state;
  if (!isBlank(prevText) && isBlank(nextText)) return pushVersion(state, prevText, now);
  if (prevText.length > 0 && nextText.length < prevText.length * 0.5) {
    return pushVersion(state, prevText, now);
  }
  if (now - state.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS && nextText !== state.lastSnapshotText) {
    return pushVersion(state, nextText, now);
  }
  return state;
}

/**
 * When a saved draft is loaded in a new page session and the composer then holds different text
 * that does not extend it, the old text would be overwritten. Keep it as a version first.
 */
export function needsPreserve(oldText: string, newText: string): boolean {
  return !isBlank(oldText) && newText !== oldText && !newText.startsWith(oldText);
}

export function initialVersionState(
  versions: Version[],
  fallbackAt: number,
  fallbackText: string,
): VersionState {
  const last = versions[versions.length - 1];
  return {
    versions,
    lastSnapshotAt: last?.at ?? fallbackAt,
    lastSnapshotText: last?.text ?? fallbackText,
  };
}
