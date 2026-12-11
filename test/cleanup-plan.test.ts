import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, planCleanup, type AttachmentCandidate } from '../src/shared/cleanup-plan.ts';
import { base64ToBytes, bytesToBase64 } from '../src/shared/b64.ts';

const NOW = 1_000 * DAY_MS;
const MB = 1024 * 1024;
const att = (id: string, ageDays: number, sizeMB: number, over: Partial<AttachmentCandidate> = {}): AttachmentCandidate => ({
  id,
  messageId: `m-${id}`,
  createdAt: NOW - ageDays * DAY_MS,
  size: sizeMB * MB,
  hasBlob: true,
  ...over,
});
const plan = (attachments: AttachmentCandidate[], over: { pinned?: string[]; days?: number; capMB?: number } = {}) =>
  planCleanup({
    attachments,
    pinnedMessageIds: new Set(over.pinned ?? []),
    now: NOW,
    maxAgeDays: over.days ?? 30,
    maxBytes: (over.capMB ?? 500) * MB,
  });
const ids = (p: ReturnType<typeof plan>) => p.purge.map((x) => x.id);

test('nothing to do when everything is recent and under the cap', () => {
  const p = plan([att('a', 1, 10), att('b', 2, 10)]);
  assert.deepEqual(p.purge, []);
  assert.equal(p.unresolvedOverCap, false);
});

test('age rule removes files older than the limit', () => {
  const p = plan([att('old', 31, 1), att('new', 29, 1)]);
  assert.deepEqual(p.purge, [{ id: 'old', size: MB, reason: 'age' }]);
});

test('age rule is strict: exactly the limit is kept', () => {
  assert.deepEqual(plan([att('edge', 30, 1)]).purge, []);
});

test('size rule removes the OLDEST first until under the cap', () => {
  const p = plan([att('newest', 1, 6), att('middle', 5, 6), att('oldest', 9, 6)], { capMB: 10 });
  assert.deepEqual(ids(p), ['oldest', 'middle']);
  assert.ok(p.purge.every((x) => x.reason === 'size'));
  assert.equal(p.bytesAfter, 6 * MB);
});

test('size rule stops as soon as the total fits', () => {
  const p = plan([att('a', 3, 4), att('b', 2, 4), att('c', 1, 4)], { capMB: 8 });
  assert.deepEqual(ids(p), ['a']);
});

test('exactly at the cap is fine', () => {
  assert.deepEqual(plan([att('a', 1, 5), att('b', 2, 5)], { capMB: 10 }).purge, []);
});

test('age removals count toward getting under the cap, so fewer size removals are needed', () => {
  const p = plan([att('ancient', 40, 8), att('a', 2, 6), att('b', 1, 6)], { capMB: 12 });
  assert.deepEqual(p.purge.map((x) => [x.id, x.reason]), [['ancient', 'age']]);
});

test('pinned items are exempt from both rules, and still count toward the total', () => {
  const p = plan([att('pinnedOld', 90, 8, { messageId: 'keep' }), att('x', 5, 6), att('y', 1, 6)], {
    pinned: ['keep'],
    capMB: 15,
  });
  assert.deepEqual(ids(p), ['x']); // 20 MB total, removing the oldest unpinned gets to 14 MB
  assert.equal(p.unresolvedOverCap, false);
});

test('a big pinned file removes every unpinned file and reports the cap as unresolved', () => {
  const p = plan([att('pinnedBig', 90, 20, { messageId: 'keep' }), att('x', 5, 6), att('y', 1, 6)], {
    pinned: ['keep'],
    capMB: 15,
  });
  assert.deepEqual(ids(p), ['x', 'y']);
  assert.equal(p.unresolvedOverCap, true);
});

test('pinned files alone over the cap: reported as unresolved, nothing else touched', () => {
  const p = plan([att('p1', 1, 8, { messageId: 'k1' }), att('p2', 2, 8, { messageId: 'k2' })], {
    pinned: ['k1', 'k2'],
    capMB: 10,
  });
  assert.deepEqual(p.purge, []);
  assert.equal(p.unresolvedOverCap, true);
});

test('reference-only and already purged attachments are ignored', () => {
  const p = plan([att('ref', 99, 0, { hasBlob: false }), att('gone', 99, 50, { hasBlob: false }), att('ok', 1, 1)]);
  assert.deepEqual(p.purge, []);
  assert.equal(p.bytesBefore, MB);
});

test('base64 round trip preserves every byte value, across chunk boundaries', () => {
  const bytes = new Uint8Array(100_000);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) % 256;
  const back = base64ToBytes(bytesToBase64(bytes));
  assert.equal(back.length, bytes.length);
  assert.ok(back.every((v, i) => v === bytes[i]));
});

test('base64 handles empty input', () => {
  assert.equal(base64ToBytes(bytesToBase64(new Uint8Array(0))).length, 0);
});
