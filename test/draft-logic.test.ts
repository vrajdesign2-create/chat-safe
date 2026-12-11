// Run with: npm test  (Node's built-in test runner, no extra dependencies)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_VERSIONS,
  SNAPSHOT_INTERVAL_MS,
  applyTextChange,
  initialVersionState,
  needsPreserve,
  pushVersion,
  type VersionState,
} from '../src/content/draft-logic.ts';

const fresh = (at = 0): VersionState => ({ versions: [], lastSnapshotAt: at, lastSnapshotText: '' });

test('no change, no snapshot', () => {
  const s = fresh();
  assert.equal(applyTextChange(s, 'abc', 'abc', 1000), s);
});

test('small edits inside 30 s do not snapshot', () => {
  const s = applyTextChange(fresh(0), 'hello', 'hello world', 5000);
  assert.equal(s.versions.length, 0);
});

test('time rule: 30 s passed and text changed snapshots the current text', () => {
  const s = applyTextChange(fresh(0), 'hello', 'hello world', SNAPSHOT_INTERVAL_MS);
  assert.deepEqual(s.versions, [{ text: 'hello world', at: SNAPSHOT_INTERVAL_MS }]);
  assert.equal(s.lastSnapshotAt, SNAPSHOT_INTERVAL_MS);
});

test('time rule does not repeat when text equals the last snapshot', () => {
  const a = applyTextChange(fresh(0), 'a', 'ab', SNAPSHOT_INTERVAL_MS);
  const b = applyTextChange(a, 'ab', 'ab', SNAPSHOT_INTERVAL_MS * 3);
  assert.equal(b.versions.length, 1);
});

test('big delete (below 50%) snapshots the text from before the delete', () => {
  const long = 'x'.repeat(100);
  const s = applyTextChange(fresh(0), long, 'x'.repeat(49), 1000);
  assert.deepEqual(s.versions, [{ text: long, at: 1000 }]);
});

test('exactly 50% is not a big delete', () => {
  const long = 'x'.repeat(100);
  const s = applyTextChange(fresh(0), long, 'x'.repeat(50), 1000);
  assert.equal(s.versions.length, 0);
});

test('clearing the composer keeps the previous text, preserving line breaks', () => {
  const text = 'line one\n\nline three\n  indented ';
  const s = applyTextChange(fresh(0), text, '', 2000);
  assert.equal(s.versions[0]?.text, text);
});

test('clearing already blank text does nothing', () => {
  const s = applyTextChange(fresh(0), '  \n', '', 2000);
  assert.equal(s.versions.length, 0);
});

test('whitespace-only text is never stored as a version', () => {
  assert.equal(pushVersion(fresh(), ' \n\t', 5).versions.length, 0);
});

test('exact repeat of the newest version is not added twice', () => {
  const a = pushVersion(fresh(), 'same', 1);
  const b = pushVersion(a, 'same', 2);
  assert.equal(b.versions.length, 1);
  assert.equal(b.versions[0]?.at, 1);
});

test('caps at 20 versions and drops the oldest first', () => {
  let s = fresh();
  for (let i = 0; i < 25; i++) s = pushVersion(s, `v${i}`, i);
  assert.equal(s.versions.length, MAX_VERSIONS);
  assert.equal(s.versions[0]?.text, 'v5');
  assert.equal(s.versions[MAX_VERSIONS - 1]?.text, 'v24');
});

test('needsPreserve: replacing saved text with unrelated text keeps the old one', () => {
  assert.equal(needsPreserve('old draft', 'brand new'), true);
});

test('needsPreserve: extending the saved text does not', () => {
  assert.equal(needsPreserve('old draft', 'old draft plus more'), false);
});

test('needsPreserve: identical or blank old text does not', () => {
  assert.equal(needsPreserve('same', 'same'), false);
  assert.equal(needsPreserve('  ', 'new'), false);
});

test('initialVersionState uses the newest version as the baseline', () => {
  const s = initialVersionState([{ text: 'a', at: 10 }, { text: 'b', at: 20 }], 99, 'zzz');
  assert.equal(s.lastSnapshotAt, 20);
  assert.equal(s.lastSnapshotText, 'b');
  const empty = initialVersionState([], 99, 'zzz');
  assert.equal(empty.lastSnapshotAt, 99);
  assert.equal(empty.lastSnapshotText, 'zzz');
});
