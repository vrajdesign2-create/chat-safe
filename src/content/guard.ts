// Send guard: confirms before sending, or swaps Enter and Ctrl/Cmd+Enter. It is also the single
// place that knows a send was triggered, and tells capture so the draft can be marked "sent".
// Decisions live in guard-logic.ts; claude.ai specifics live in adapter.ts.
import type { Settings } from '../shared/types';
import { onSettingsChanged } from '../shared/settings';
import type { ConfirmBar } from '../ui/confirm-bar';
import * as adapter from './adapter';
import { bus } from './bus';
import { capture } from './capture';
import { decideEnter, looksUnfinished } from './guard-logic';

class SendGuard {
  private settings!: Settings;
  private bar!: ConfirmBar;
  private host: HTMLElement | null = null;
  private composer: HTMLElement | null = null;
  private visible = false;
  /** Composer text when the bar was shown. A confirm only counts if it is unchanged. */
  private shownText = '';

  start(settings: Settings, bar: ConfirmBar, host: HTMLElement): void {
    this.settings = settings;
    this.bar = bar;
    this.host = host;

    onSettingsChanged((s) => {
      this.settings = s;
      if (this.visible && s.sendGuard !== 'inline') this.dismiss();
    });
    bus.on('composer', (el) => {
      this.composer = el;
      this.dismiss();
    });
    bus.on('conversation', () => this.dismiss());

    // On window, in the capture phase: runs before any handler the page has on the composer.
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('click', this.onClick, true);
    window.addEventListener('mousedown', this.onMouseDown, true);
    window.addEventListener('input', this.onInput, true);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.dismiss();
    });
  }

  // ---- helpers ----

  private inComposer(target: EventTarget | null): boolean {
    return !!this.composer && target instanceof Node && this.composer.contains(target);
  }

  private readText(): string {
    return this.composer?.isConnected ? adapter.readComposerText(this.composer) : '';
  }

  private ask(text: string): void {
    this.visible = true;
    this.shownText = text;
    this.bar.show({
      chars: Array.from(text).length,
      files: capture.attachmentCount(),
      timeoutMs: Math.max(2, this.settings.confirmTimeoutSec) * 1000,
      onSend: () => this.confirmFromBar(),
      onCancel: () => this.dismiss(),
    });
  }

  private dismiss(): void {
    if (!this.visible) return;
    this.visible = false;
    this.shownText = '';
    this.bar.hide();
  }

  private confirmFromBar(): void {
    const unchanged = this.readText() === this.shownText;
    this.dismiss();
    if (unchanged) this.sendNow();
  }

  /** Records the send (reading the text before the page clears it), then triggers it. */
  private sendNow(): void {
    capture.notifySendTriggered();
    if (adapter.triggerSend() === 'failed') {
      bus.emit('status', {
        kind: 'error',
        message: 'ChatSafe could not press Send for you. Press the Send button yourself.',
        fatal: false,
      });
    }
  }

  private stop(e: Event): void {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  // ---- events ----

  private onKeyDown = (e: KeyboardEvent): void => {
    if (adapter.isProgrammaticSend()) return;

    if (e.key === 'Escape' && this.visible) {
      this.stop(e);
      this.dismiss();
      return;
    }
    if (e.key !== 'Enter' || !this.inComposer(e.target)) return;
    // A pop-up list (the "/" skill or command picker) is open: Enter picks an item, so let the
    // page handle it and do not treat it as a send.
    if (adapter.isPagePopupOpen(this.composer)) {
      if (this.visible) this.dismiss();
      return;
    }

    const text = this.readText();
    // If the text changed since the bar appeared, the bar is stale: start over.
    if (this.visible && text !== this.shownText) this.dismiss();

    const action = decideEnter({
      mode: this.settings.sendGuard,
      key: e.key,
      isComposing: e.isComposing,
      keyCode: e.keyCode,
      repeat: e.repeat,
      shift: e.shiftKey,
      alt: e.altKey,
      ctrl: e.ctrlKey,
      meta: e.metaKey,
      // A message with files and no text is still a message.
      blank: text.trim() === '' && capture.attachmentCount() === 0,
      smartConfirm: this.settings.smartConfirm,
      unfinished: looksUnfinished(text, this.settings.smartConfirmMinChars),
    });
    switch (action) {
      case 'ignore':
        return;
      case 'send-native':
        capture.notifySendTriggered();
        return;
      case 'block':
        this.stop(e);
        return;
      case 'newline':
        this.stop(e);
        adapter.insertLineBreak();
        return;
      case 'send-intercepted':
        this.stop(e);
        this.sendNow();
        return;
      case 'ask':
        this.stop(e);
        // After the stale check above, a visible bar always belongs to this exact text, so
        // this Enter is the confirmation.
        if (this.visible) {
          this.dismiss();
          this.sendNow();
        } else {
          this.ask(text);
        }
        return;
    }
  };

  private onClick = (e: MouseEvent): void => {
    if (adapter.isProgrammaticSend() || !adapter.isSendButtonTarget(e.target)) return;
    const text = this.readText();
    if (text.trim() === '' && capture.attachmentCount() === 0) return; // nothing to send, never confirm

    const s = this.settings;
    const guarded =
      s.sendGuard === 'inline' &&
      s.confirmOnSendButton &&
      (!s.smartConfirm || looksUnfinished(text, s.smartConfirmMinChars));

    if (!guarded) {
      capture.notifySendTriggered();
      return;
    }
    this.stop(e);
    if (this.visible && text === this.shownText) {
      this.dismiss();
      this.sendNow();
    } else {
      this.ask(text);
      this.composer?.focus();
    }
  };

  /** Clicking elsewhere dismisses the bar. The Send button is excluded so a second click confirms. */
  private onMouseDown = (e: MouseEvent): void => {
    if (!this.visible) return;
    if (e.target === this.host || adapter.isSendButtonTarget(e.target)) return;
    this.dismiss();
  };

  /** Typing, pasting or deleting anything dismisses the bar without sending. */
  private onInput = (e: Event): void => {
    if (this.visible && this.inComposer(e.target)) this.dismiss();
  };
}

export const guard = new SendGuard();
