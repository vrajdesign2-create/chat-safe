// Tiny typed event bus so capture and the UI (both in the content script) stay decoupled.
import type { MessageRecord } from '../shared/types';
import type { ConversationInfo } from './adapter';

export type StatusEvent =
  | { kind: 'saved'; at: number }
  | { kind: 'working'; message: string }
  | { kind: 'paused' }
  | { kind: 'idle' }
  | { kind: 'error'; message: string; fatal: boolean };

/** A reply that has finished streaming (or was already on the page), ready for a TL;DR button. */
export interface ReplyInfo {
  el: HTMLElement;
  text: string;
}

interface Events {
  reply: ReplyInfo;
  /** The keyboard shortcut (or another part of the UI) asks the history panel to open or close. */
  panel: { action: 'toggle' | 'open' | 'close' };
  status: StatusEvent;
  /** A message record was written to storage. */
  saved: MessageRecord;
  /** The panel deleted a message. Capture drops its in-memory reference to it. */
  deleted: string;
  composer: HTMLElement | null;
  conversation: ConversationInfo;
  /** The send confirmation bar was shown or hidden. */
  guard: { visible: boolean };
}

class Bus {
  private target = new EventTarget();

  emit<K extends keyof Events>(name: K, detail: Events[K]): void {
    this.target.dispatchEvent(new CustomEvent(name, { detail }));
  }

  /** Returns an unsubscribe function. */
  on<K extends keyof Events>(name: K, cb: (detail: Events[K]) => void): () => void {
    const handler = (e: Event): void => cb((e as CustomEvent<Events[K]>).detail);
    this.target.addEventListener(name, handler);
    return () => this.target.removeEventListener(name, handler);
  }
}

export const bus = new Bus();
