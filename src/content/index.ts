import { callDb, isPanelMessage, ping } from '../shared/messaging';
import { getSettings } from '../shared/settings';
import { notifyChange } from '../shared/sync';
import { log, warn } from '../shared/util';
import { mountConfirmBar } from '../ui/confirm-bar';
import { mountIndicator } from '../ui/indicator';
import { mountPanel } from '../ui/panel';
import { mountTldr } from '../ui/tldr-ui';
import { createRoot } from '../ui/root';
import { diagnose } from './adapter';
import { bus } from './bus';
import { capture } from './capture';
import { guard } from './guard';
import { replies } from './replies';

async function boot(): Promise<void> {
  const settings = await getSettings();

  if (!(await ping())) {
    warn('service worker did not answer');
    return;
  }
  const stats = await callDb('getStats');

  const root = createRoot();
  mountIndicator(root);
  mountPanel(root);
  // The guard subscribes to the composer event, so it starts before capture finds the composer.
  guard.start(settings, mountConfirmBar(root), root.host);
  capture.start(settings);

  // Keep other open tabs and the settings page current after anything is saved, pinned or deleted.
  bus.on('saved', () => notifyChange('changed'));
  bus.on('deleted', () => notifyChange('changed'));

  // The keyboard shortcut arrives from the service worker.
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || !isPanelMessage(message)) return;
    bus.emit('panel', { action: 'toggle' });
  });
  replies.start(settings);
  mountTldr(settings);

  // Never log the API key.
  const shown = { ...settings, anthropicApiKey: settings.anthropicApiKey ? '(saved)' : '' };
  log('ready', { settings: shown, stats, adapter: diagnose() });
}

boot().catch((err) => {
  // After an extension reload, old content scripts lose their connection. A page refresh fixes it.
  warn('boot failed (try refreshing the page)', err);
});
