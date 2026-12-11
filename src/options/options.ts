import { runCleanupAndLog } from '../background/handler';
import { API_ORIGIN, testAnthropicKey } from '../shared/anthropic';
import { clearAll, getStats } from '../shared/db';
import { buildExport, importExport } from '../shared/export-import';
import { ImportError } from '../shared/export-format';
import { notifyChange } from '../shared/sync';
import { getSettings, markDataCleared, onSettingsChanged, updateSettings } from '../shared/settings';
import type { CleanupLog, Settings } from '../shared/types';

const statusEl = document.getElementById('status') as HTMLElement;
const usageEl = document.getElementById('usage') as HTMLElement;
const logEl = document.getElementById('cleanup-log') as HTMLElement;
const keyInput = document.getElementById('api-key') as HTMLInputElement;
const keyStatus = document.getElementById('key-status') as HTMLElement;
let statusTimer: number | undefined;

function say(text: string, isError = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
  window.clearTimeout(statusTimer);
  if (!isError) statusTimer = window.setTimeout(() => (statusEl.textContent = ''), 2000);
}

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function controls(): Control[] {
  return Array.from(document.querySelectorAll<Control>('[data-key]'));
}

function keyOf(el: Control): keyof Settings {
  return el.dataset.key as keyof Settings;
}

function render(settings: Settings): void {
  for (const el of controls()) {
    const value = settings[keyOf(el)];
    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      el.checked = Boolean(value);
    } else if (el.dataset.lines !== undefined) {
      el.value = Array.isArray(value) ? value.join('\n') : '';
    } else {
      el.value = value === null || value === undefined ? '' : String(value);
    }
  }
}

/** Returns the parsed value, or undefined when the input is not valid yet. */
function read(el: Control): Settings[keyof Settings] | undefined {
  if (el instanceof HTMLInputElement && el.type === 'checkbox') return el.checked;
  if (el.dataset.lines !== undefined) {
    return el.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (el instanceof HTMLInputElement && el.type === 'number') {
    if (el.value === '') return el.dataset.nullable !== undefined ? null : undefined;
    const n = Number(el.value);
    return Number.isFinite(n) ? n : undefined;
  }
  return el.value;
}

async function onChange(el: Control): Promise<void> {
  const value = read(el);
  if (value === undefined) return; // ignore half-typed numbers
  try {
    await updateSettings({ [keyOf(el)]: value } as Partial<Settings>);
    say('Saved');
  } catch (err) {
    say(`Could not save: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

async function refreshUsage(): Promise<void> {
  try {
    const stats = await getStats();
    const est = await navigator.storage?.estimate?.();
    const total = est?.usage !== undefined ? ` Total extension storage: ${formatBytes(est.usage)}.` : '';
    usageEl.textContent =
      `${stats.messageCount} saved messages, ${stats.attachmentCount} attachments ` +
      `(${formatBytes(stats.attachmentBytes)}).${total}`;
  } catch (err) {
    usageEl.textContent = `Could not read storage usage: ${err instanceof Error ? err.message : String(err)}`;
  }
}


function showKeyStatus(text: string, isError = false): void {
  keyStatus.textContent = text;
  keyStatus.classList.toggle('error', isError);
}

function describeKey(key: string): string {
  return key ? `A key is saved (ends in ${key.slice(-4)}).` : 'No key saved. Summaries use Chrome on-device or a quick extract.';
}

async function ensureApiPermission(): Promise<boolean> {
  if (await chrome.permissions.contains({ origins: [API_ORIGIN] })) return true;
  return chrome.permissions.request({ origins: [API_ORIGIN] }); // needs the click that called us
}

async function onSaveKey(): Promise<void> {
  const key = keyInput.value.trim();
  if (key === '') {
    showKeyStatus('Paste a key first.', true);
    return;
  }
  try {
    if (!(await ensureApiPermission())) {
      showKeyStatus('Not saved: Chrome did not grant ChatSafe permission to contact api.anthropic.com.', true);
      return;
    }
    await updateSettings({ anthropicApiKey: key });
    keyInput.value = '';
    showKeyStatus(`Saved. ${describeKey(key)} Use "Test key" to check it.`);
  } catch (err) {
    showKeyStatus(`Could not save: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function onTestKey(): Promise<void> {
  const settings = await getSettings();
  const key = keyInput.value.trim() || settings.anthropicApiKey;
  if (key === '') {
    showKeyStatus('No key to test. Paste one and press "Save key" first.', true);
    return;
  }
  showKeyStatus('Testing...');
  try {
    if (!(await ensureApiPermission())) {
      showKeyStatus('Chrome did not grant ChatSafe permission to contact api.anthropic.com.', true);
      return;
    }
    await testAnthropicKey(key, settings.anthropicModel.trim() || 'claude-haiku-5-5');
    showKeyStatus(`The key works with model ${settings.anthropicModel}. This test sent no message text.`);
  } catch (err) {
    showKeyStatus(`Test failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function onRemoveKey(): Promise<void> {
  try {
    await updateSettings({ anthropicApiKey: '' });
    keyInput.value = '';
    await chrome.permissions.remove({ origins: [API_ORIGIN] });
    showKeyStatus('Key removed. ChatSafe can no longer contact api.anthropic.com.');
  } catch (err) {
    showKeyStatus(`Could not remove: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

const MAX_IMPORT_BYTES = 400 * 1024 * 1024;

function importStatus(text: string, isError = false): void {
  const el = document.getElementById('import-status') as HTMLElement;
  el.textContent = text;
  el.classList.toggle('error', isError);
}

async function refreshExportSize(): Promise<void> {
  const box = document.getElementById('export-files') as HTMLInputElement;
  const el = document.getElementById('export-size') as HTMLElement;
  const stats = await getStats();
  el.textContent = box.checked
    ? `Files add about ${formatBytes(Math.ceil((stats.attachmentBytes * 4) / 3))} to the export.`
    : `${stats.messageCount} messages. Attachment names are included, file contents are not.`;
}

async function onExport(): Promise<void> {
  const includeFiles = (document.getElementById('export-files') as HTMLInputElement).checked;
  const btn = document.getElementById('export-btn') as HTMLButtonElement;
  btn.disabled = true;
  importStatus('Preparing the export...');
  try {
    const { blob, messages, files } = await buildExport(includeFiles);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chatsafe-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    importStatus(`Exported ${messages} messages${includeFiles ? ` and ${files} files` : ''} (${formatBytes(blob.size)}).`);
  } catch (err) {
    importStatus(`Export failed: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    btn.disabled = false;
  }
}

async function onImport(input: HTMLInputElement): Promise<void> {
  const file = input.files?.[0];
  input.value = ''; // so choosing the same file again still fires
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) {
    importStatus(`That file is ${formatBytes(file.size)}. Import files over ${formatBytes(MAX_IMPORT_BYTES)} are not supported. Export without attachment files and try again.`, true);
    return;
  }
  importStatus('Importing...');
  try {
    const s = await importExport(await file.text());
    notifyChange('changed');
    void refreshUsage();
    const parts = [`${s.added} added`, `${s.replaced} updated`, `${s.unchanged} already up to date`, `${s.duplicates} duplicates skipped`];
    if (s.files > 0) parts.push(`${s.files} files restored`);
    if (s.skipped > 0) parts.push(`${s.skipped} invalid entries ignored`);
    importStatus(`Import finished: ${parts.join(', ')}.`);
  } catch (err) {
    importStatus(err instanceof ImportError ? err.message : `Import failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function describeLog(log: CleanupLog): string {
  const when = new Date(log.at).toLocaleString();
  const parts: string[] = [];
  if (log.purgedCount > 0) {
    const why: string[] = [];
    if (log.byAge > 0) why.push(`${log.byAge} older than ${log.attachmentDays} days`);
    if (log.bySize > 0) why.push(`${log.bySize} to stay under the ${formatBytes(log.capBytes)} cap`);
    parts.push(`removed ${log.purgedCount} attachment${log.purgedCount === 1 ? '' : 's'} (${formatBytes(log.purgedBytes)}; ${why.join(', ')})`);
  } else {
    parts.push('no attachments needed removing');
  }
  if (log.deletedMessages > 0) parts.push(`deleted ${log.deletedMessages} old message${log.deletedMessages === 1 ? '' : 's'}`);
  let text = `Last cleanup ${when}: ${parts.join('; ')}. File names and thumbnails are kept.`;
  if (log.unresolvedOverCap) {
    text += ' Storage is still over the cap because the rest is pinned. Unpin items or raise the cap.';
  }
  return text;
}

async function refreshLog(): Promise<void> {
  const stored = (await chrome.storage.local.get('cleanupLog')) as { cleanupLog?: CleanupLog };
  logEl.textContent = stored.cleanupLog ? describeLog(stored.cleanupLog) : 'No cleanup has removed anything yet.';
}

async function init(): Promise<void> {
  render(await getSettings());
  void refreshUsage();
  void refreshLog();
  void refreshExportSize();
  document.getElementById('export-files')?.addEventListener('change', () => void refreshExportSize());
  document.getElementById('export-btn')?.addEventListener('click', () => void onExport());
  document.getElementById('import-file')?.addEventListener('change', (e) => void onImport(e.target as HTMLInputElement));
  showKeyStatus(describeKey((await getSettings()).anthropicApiKey));
  document.getElementById('key-save')?.addEventListener('click', () => void onSaveKey());
  document.getElementById('key-test')?.addEventListener('click', () => void onTestKey());
  document.getElementById('key-remove')?.addEventListener('click', () => void onRemoveKey());

  document.getElementById('cleanup-now')?.addEventListener('click', async () => {
    try {
      await runCleanupAndLog('manual');
      await refreshLog();
      void refreshUsage();
      say('Cleanup done');
    } catch (err) {
      say(`Cleanup failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  });

  for (const el of controls()) {
    el.addEventListener('change', () => void onChange(el));
  }

  // Keep the form in sync if settings change in another tab. Skip the field being edited.
  onSettingsChanged((s) => {
    const active = document.activeElement;
    for (const el of controls()) {
      if (el === active) continue;
      const only: Partial<Settings> = { [keyOf(el)]: s[keyOf(el)] };
      render({ ...s, ...only });
    }
  });

  document.getElementById('delete-all')?.addEventListener('click', async () => {
    const ok = confirm(
      'Delete every saved message and attachment? This cannot be undone. Your settings are kept.',
    );
    if (!ok) return;
    try {
      await clearAll();
      await markDataCleared();
      say('All saved data deleted');
      void refreshUsage();
    } catch (err) {
      say(`Could not delete: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  });
}

void init();
