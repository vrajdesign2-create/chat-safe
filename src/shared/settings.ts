import type { Settings } from './types';

const KEY = 'settings';

export const DEFAULT_SETTINGS: Settings = {
  sendGuard: 'inline',
  confirmTimeoutSec: 10,
  confirmOnSendButton: false,
  smartConfirm: false,
  smartConfirmMinChars: 40,

  tldrMode: 'click',
  tldrEngine: 'auto',
  tldrFormat: 'bullets',
  tldrMinChars: 800,
  anthropicApiKey: '',
  anthropicModel: 'claude-haiku-5-5',

  textRetentionDays: null,
  attachmentRetentionDays: 30,
  attachmentMaxMB: 500,

  pauseSaving: false,
  excludedConvIds: [],
};

export async function getSettings(): Promise<Settings> {
  const raw = await chrome.storage.local.get(KEY);
  const stored = (raw[KEY] ?? {}) as Partial<Settings>;
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export async function resetSettings(): Promise<void> {
  await chrome.storage.local.set({ [KEY]: DEFAULT_SETTINGS });
}

const CLEARED_KEY = 'dataClearedAt';

/** Tells every open claude.ai tab that all saved data was deleted, so they drop what they cache. */
export async function markDataCleared(): Promise<void> {
  await chrome.storage.local.set({ [CLEARED_KEY]: Date.now() });
}

export function onDataCleared(cb: () => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[CLEARED_KEY]) cb();
  });
}

/** Calls cb with the full, merged settings whenever any tab or page changes them. */
export function onSettingsChanged(cb: (settings: Settings) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[KEY]) return;
    const stored = (changes[KEY].newValue ?? {}) as Partial<Settings>;
    cb({ ...DEFAULT_SETTINGS, ...stored });
  });
}
