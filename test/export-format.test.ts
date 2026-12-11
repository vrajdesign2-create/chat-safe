import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decideMerge,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  ImportError,
  parseExport,
} from '../src/shared/export-format.ts';
import { matchesWords, searchWords } from '../src/shared/search.ts';

const msg = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'm1',
  convId: 'c1',
  convUrl: 'https://claude.ai/chat/c1',
  convTitle: 'Trip',
  role: 'user',
  status: 'sent',
  text: 'hello',
  versions: [],
  attachmentIds: ['a1'],
  tldr: null,
  pinned: false,
  createdAt: 1,
  updatedAt: 2,
  contentHash: 'evil',
  ...over,
});
const file = (messages: unknown[], attachments: unknown[] = [], over: Record<string, unknown> = {}): string =>
  JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: 1, includesFiles: true, messages, attachments, ...over });

describe('parseExport', () => {
  it('reads a valid file and never trusts the stored hash', () => {
    const out = parseExport(file([msg()], [{ id: 'a1', messageId: 'm1', name: 'x.txt', mime: 'text/plain', size: 3, data: 'YWJj' }]));
    assert.equal(out.messages.length, 1);
    assert.equal(out.messages[0]?.contentHash, '');
    assert.equal(out.attachments[0]?.data, 'YWJj');
    assert.equal(out.skipped, 0);
  });
  it('rejects non-JSON, foreign files and newer versions', () => {
    assert.throws(() => parseExport('nope'), ImportError);
    assert.throws(() => parseExport('{"format":"other"}'), ImportError);
    assert.throws(() => parseExport(file([], [], { version: 99 })), /newer version/);
    assert.throws(() => parseExport(file([], [], { messages: 'x' })), ImportError);
  });
  it('drops invalid messages and duplicate ids, and counts them', () => {
    const out = parseExport(
      file([msg(), msg(), msg({ id: 'm2', status: 'weird' }), msg({ id: '' }), 'junk', msg({ id: 'm3', text: 5 })]),
    );
    assert.equal(out.messages.length, 1);
    assert.equal(out.skipped, 5);
  });
  it('drops attachments of unknown messages and bad base64', () => {
    const out = parseExport(
      file([msg()], [
        { id: 'a1', messageId: 'm1', data: '***not base64***' },
        { id: 'a2', messageId: 'ghost' },
        { id: 'a3', messageId: 'm1', thumb: 'javascript:alert(1)', purged: 'bogus' },
      ]),
    );
    assert.equal(out.attachments.length, 2);
    assert.equal(out.attachments[0]?.data, null);
    assert.equal(out.attachments[1]?.thumb, null);
    assert.equal(out.attachments[1]?.purged, null);
    assert.equal(out.skipped, 1);
  });
  it('keeps at most 20 versions and sanitizes the summary', () => {
    const versions = Array.from({ length: 30 }, (_, i) => ({ text: `v${i}`, at: i }));
    const out = parseExport(file([msg({ versions, tldr: { text: 't', source: 'hacker', at: 5 } })]));
    assert.equal(out.messages[0]?.versions.length, 20);
    assert.equal(out.messages[0]?.versions[19]?.text, 'v29');
    assert.equal(out.messages[0]?.tldr?.source, 'extractive');
  });
  it('keeps text exactly, including line breaks and spaces', () => {
    const text = '  line one\n\n  line two  ';
    assert.equal(parseExport(file([msg({ text })])).messages[0]?.text, text);
  });
});

describe('decideMerge', () => {
  const a = parseExport(file([msg({ updatedAt: 10 })])).messages[0]!;
  const older = { ...a, updatedAt: 5 };
  const newer = { ...a, updatedAt: 20 };
  it('replaces only when the incoming copy is newer', () => {
    assert.equal(decideMerge(a, older, undefined), 'replace');
    assert.equal(decideMerge(a, newer, undefined), 'skip-older');
    assert.equal(decideMerge(a, { ...a }, undefined), 'skip-older');
  });
  it('skips identical content in the same chat, adds otherwise', () => {
    assert.equal(decideMerge(a, undefined, newer), 'skip-duplicate');
    assert.equal(decideMerge(a, undefined, undefined), 'add');
  });
});

describe('search words', () => {
  it('splits and lowercases', () => {
    assert.deepEqual(searchWords('  Foo   BAR '), ['foo', 'bar']);
    assert.deepEqual(searchWords(undefined), []);
  });
  it('needs every word, in any order, case-insensitively', () => {
    assert.ok(matchesWords('The Quick brown fox', ['fox', 'quick']));
    assert.ok(!matchesWords('The Quick brown fox', ['fox', 'dog']));
  });
});
