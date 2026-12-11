import { getSettings, updateSettings } from '../shared/settings';
import { NS, type PanelMessage } from '../shared/messaging';
import { handleRequest, isOurRequest, runCleanupAndLog } from './handler';

const CLEANUP_ALARM = 'chatsafe-cleanup';

/** Makes sure the daily cleanup alarm exists. Safe to call on every service worker start. */
async function ensureAlarm(): Promise<void> {
  if (!(await chrome.alarms.get(CLEANUP_ALARM))) {
    chrome.alarms.create(CLEANUP_ALARM, { delayInMinutes: 5, periodInMinutes: 24 * 60 });
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  // Write defaults once so every context reads the same complete object.
  await updateSettings(await getSettings());
  await ensureAlarm();
});

chrome.runtime.onStartup.addListener(() => void ensureAlarm());

// Listeners must be registered synchronously at the top level, so the worker can be woken by them.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CLEANUP_ALARM) void runCleanupAndLog('daily');
});

// The keyboard shortcut (default Alt+Shift+H, changeable at chrome://extensions/shortcuts).
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-panel') return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    // The url is only visible for tabs on claude.ai (our host permission), so this also filters.
    if (tab?.id === undefined || !tab.url?.startsWith('https://claude.ai/')) return;
    const message: PanelMessage = { ns: NS, kind: 'toggle-panel' };
    await chrome.tabs.sendMessage(tab.id, message);
  } catch {
    // The tab has no ChatSafe content script yet (just opened, or the extension was reloaded).
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Accept only messages from this extension's own content scripts and pages.
  if (sender.id !== chrome.runtime.id || !isOurRequest(message)) return false;
  void handleRequest(message).then(sendResponse);
  return true; // keep the channel open for the async response
});

void ensureAlarm();
