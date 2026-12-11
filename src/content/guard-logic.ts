// Pure decisions for the send guard (spec section 6). No DOM, so it is unit tested.
import type { SendGuardMode } from '../shared/types';

export type EnterAction =
  /** Do nothing; the page handles the key as usual. */
  | 'ignore'
  /** Let the page send, and record that a send was triggered. */
  | 'send-native'
  /**
   * Block the key and ask. The controller shows the confirm bar, or, when the bar is already
   * showing for this same text, treats this Enter as the confirmation and sends.
   */
  | 'ask'
  /** Block the key and do nothing else (a held-down key must never ask or confirm). */
  | 'block'
  /** Swap mode: block the key and insert a line break instead. */
  | 'newline'
  /** Swap mode: block the key and send now (Ctrl or Cmd+Enter). */
  | 'send-intercepted';

export interface EnterInput {
  mode: SendGuardMode;
  key: string;
  isComposing: boolean;
  keyCode: number;
  repeat: boolean;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  /** Composer holds only whitespace. */
  blank: boolean;
  smartConfirm: boolean;
  /** Result of looksUnfinished for the current text. */
  unfinished: boolean;
}

export function decideEnter(i: EnterInput): EnterAction {
  if (i.key !== 'Enter') return 'ignore';
  // Never touch Enter while an IME (Japanese, Chinese, Hindi, ...) is composing. keyCode 229 is
  // what browsers report for IME keydowns.
  if (i.isComposing || i.keyCode === 229) return 'ignore';

  const plain = !i.shift && !i.alt && !i.ctrl && !i.meta;

  switch (i.mode) {
    case 'off':
      return plain ? 'send-native' : 'ignore';

    case 'swap':
      if (plain) return 'newline';
      if ((i.ctrl || i.meta) && !i.alt && !i.shift) {
        if (i.blank) return 'ignore';
        return i.repeat ? 'block' : 'send-intercepted';
      }
      return 'ignore';

    case 'inline':
      if (!plain) return 'ignore';
      if (i.blank) return 'send-native'; // never confirm on an empty composer
      if (i.smartConfirm && !i.unfinished) return 'send-native';
      if (i.repeat) return 'block';
      return 'ask';
  }
}

/**
 * Smart confirm: a message looks unfinished when it is shorter than minChars, or does not end
 * with . ? ! ) " : ; or a code fence. Trailing whitespace is ignored for this check only.
 */
export function looksUnfinished(text: string, minChars: number): boolean {
  const t = text.trimEnd();
  if (t.length < minChars) return true;
  if (t.endsWith('```')) return false;
  return !/[.?!)":;]$/.test(t);
}
