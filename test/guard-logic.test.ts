import test from 'node:test';
import assert from 'node:assert/strict';
import { decideEnter, looksUnfinished, type EnterInput } from '../src/content/guard-logic.ts';

const base: EnterInput = {
  mode: 'inline',
  key: 'Enter',
  isComposing: false,
  keyCode: 13,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  blank: false,
  smartConfirm: false,
  unfinished: true,
};
const d = (over: Partial<EnterInput>) => decideEnter({ ...base, ...over });

// ---- inline ----
test('inline: plain Enter asks', () => assert.equal(d({}), 'ask'));
test('inline: Shift+Enter is left alone (new line)', () => assert.equal(d({ shift: true }), 'ignore'));
test('inline: Ctrl, Alt or Meta+Enter are left alone', () => {
  assert.equal(d({ ctrl: true }), 'ignore');
  assert.equal(d({ alt: true }), 'ignore');
  assert.equal(d({ meta: true }), 'ignore');
});
test('inline: empty composer is never confirmed', () => assert.equal(d({ blank: true }), 'send-native'));
test('inline: other keys are ignored', () => assert.equal(d({ key: 'a' }), 'ignore'));
test('inline: held-down Enter is blocked, never confirms', () => assert.equal(d({ repeat: true }), 'block'));

// ---- IME ----
test('IME: Enter while composing is never intercepted, in every mode', () => {
  for (const mode of ['inline', 'swap', 'off'] as const) {
    assert.equal(d({ mode, isComposing: true }), 'ignore', mode);
    assert.equal(d({ mode, keyCode: 229 }), 'ignore', mode);
  }
});
test('IME: Ctrl+Enter while composing is ignored in swap mode', () => {
  assert.equal(d({ mode: 'swap', ctrl: true, isComposing: true }), 'ignore');
});

// ---- smart confirm ----
test('smart confirm: finished message sends without asking', () => {
  assert.equal(d({ smartConfirm: true, unfinished: false }), 'send-native');
});
test('smart confirm: unfinished message still asks', () => {
  assert.equal(d({ smartConfirm: true, unfinished: true }), 'ask');
});
test('smart confirm off: finished message still asks', () => {
  assert.equal(d({ smartConfirm: false, unfinished: false }), 'ask');
});

// ---- swap ----
test('swap: plain Enter inserts a new line', () => assert.equal(d({ mode: 'swap' }), 'newline'));
test('swap: Ctrl+Enter and Cmd+Enter send', () => {
  assert.equal(d({ mode: 'swap', ctrl: true }), 'send-intercepted');
  assert.equal(d({ mode: 'swap', meta: true }), 'send-intercepted');
});
test('swap: Shift+Enter and Alt+Enter are left alone', () => {
  assert.equal(d({ mode: 'swap', shift: true }), 'ignore');
  assert.equal(d({ mode: 'swap', alt: true }), 'ignore');
});
test('swap: Ctrl+Enter on an empty composer does nothing', () => {
  assert.equal(d({ mode: 'swap', ctrl: true, blank: true }), 'ignore');
});
test('swap: held-down Ctrl+Enter sends once, not repeatedly', () => {
  assert.equal(d({ mode: 'swap', ctrl: true, repeat: true }), 'block');
});

// ---- off ----
test('off: plain Enter goes through and is recorded as a send', () => {
  assert.equal(d({ mode: 'off' }), 'send-native');
});
test('off: modified Enter is ignored', () => assert.equal(d({ mode: 'off', shift: true }), 'ignore'));

// ---- looksUnfinished ----
test('unfinished: shorter than the minimum', () => {
  assert.equal(looksUnfinished('Thanks.', 40), true);
});
test('unfinished: long text with no closing punctuation', () => {
  assert.equal(looksUnfinished('x'.repeat(60), 40), true);
});
test('finished: long text ending with each allowed character', () => {
  for (const end of ['.', '?', '!', ')', '"', ':', ';']) {
    assert.equal(looksUnfinished('x'.repeat(60) + end, 40), false, end);
  }
});
test('finished: ends with a code fence', () => {
  assert.equal(looksUnfinished('```js\n' + 'x'.repeat(60) + '\n```', 40), false);
});
test('trailing whitespace is ignored for the ending check', () => {
  assert.equal(looksUnfinished('x'.repeat(60) + '.  \n', 40), false);
});
test('minimum is a strict less-than', () => {
  assert.equal(looksUnfinished('x'.repeat(39) + '.', 40), false);
  assert.equal(looksUnfinished('x'.repeat(38) + '.', 40), true);
});
