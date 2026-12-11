import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canAutoRun,
  extractiveSummary,
  isFiller,
  leadSentences,
  firstSentence,
  planEngines,
  splitIntoChunks,
  stripPreamble,
  summarizeLong,
  systemPrompt,
} from '../src/shared/tldr-logic.ts';

describe('planEngines', () => {
  it('auto prefers the API only when a key is saved', () => {
    assert.deepEqual(planEngines('auto', true), ['anthropic', 'chrome', 'extractive']);
    assert.deepEqual(planEngines('auto', false), ['chrome', 'extractive']);
  });
  it('a forced engine falls back only to the quick extract', () => {
    assert.deepEqual(planEngines('chrome', true), ['chrome', 'extractive']);
    assert.deepEqual(planEngines('anthropic', true), ['anthropic', 'extractive']);
    assert.deepEqual(planEngines('extractive', true), ['extractive']);
  });
  it('never sends text to the API unless the API engine is in the plan', () => {
    for (const engine of ['chrome', 'extractive'] as const) {
      assert.ok(!planEngines(engine, true).includes('anthropic'));
    }
    assert.ok(!planEngines('auto', false).includes('anthropic'));
  });
});

describe('canAutoRun', () => {
  it('needs a click when Chrome would have to download the model', () => {
    assert.equal(canAutoRun(['chrome', 'extractive'], 'downloadable'), false);
    assert.equal(canAutoRun(['chrome', 'extractive'], 'downloading'), false);
  });
  it('runs when the model is ready, missing, or another engine comes first', () => {
    assert.equal(canAutoRun(['chrome', 'extractive'], 'available'), true);
    assert.equal(canAutoRun(['chrome', 'extractive'], 'unsupported'), true);
    assert.equal(canAutoRun(['anthropic', 'chrome', 'extractive'], 'downloadable'), true);
    assert.equal(canAutoRun(['extractive'], 'downloadable'), true);
  });
});

describe('splitIntoChunks', () => {
  it('returns short text as one chunk', () => {
    assert.deepEqual(splitIntoChunks('hello', 100), ['hello']);
  });
  it('splits on paragraph breaks and respects the limit', () => {
    const paras = Array.from({ length: 6 }, (_, i) => `paragraph ${i} ${'x'.repeat(30)}`);
    const chunks = splitIntoChunks(paras.join('\n\n'), 100);
    assert.ok(chunks.length > 1);
    for (const c of chunks) assert.ok(c.length <= 100);
    assert.equal(chunks.join('\n\n'), paras.join('\n\n'));
  });
  it('hard-cuts one paragraph that is longer than the limit', () => {
    const chunks = splitIntoChunks('a'.repeat(250), 100);
    assert.deepEqual(chunks.map((c) => c.length), [100, 100, 50]);
  });
});

describe('summarizeLong', () => {
  it('calls once for text that fits', async () => {
    let calls = 0;
    const out = await summarizeLong('short', 100, async (t) => {
      calls++;
      return `S(${t})`;
    });
    assert.equal(calls, 1);
    assert.equal(out, 'S(short)');
  });
  it('summarizes chunks, then the summaries', async () => {
    const text = Array.from({ length: 10 }, (_, i) => `para ${i} ${'y'.repeat(40)}`).join('\n\n');
    const seen: number[] = [];
    const out = await summarizeLong(text, 120, async (t) => {
      seen.push(t.length);
      return 'sum';
    });
    assert.ok(seen.length > 1);
    assert.ok(seen.every((n) => n <= 120));
    assert.equal(out, 'sum');
  });
  it('stops when an engine returns more than it was given', async () => {
    const text = 'z'.repeat(1000);
    let calls = 0;
    const out = await summarizeLong(text, 100, async (t) => {
      calls++;
      return t + t; // grows
    });
    assert.ok(calls < 50);
    assert.ok(typeof out === 'string');
  });
});

describe('firstSentence', () => {
  it('stops at the first sentence end', () => {
    assert.equal(firstSentence('Use a queue. It keeps order. Done.'), 'Use a queue.');
  });
  it('does not split on decimals or abbreviations followed by lowercase', () => {
    assert.equal(firstSentence('Version 2.5 is faster, e.g. on large inputs. Next.'), 'Version 2.5 is faster, e.g. on large inputs.');
  });
  it('strips markdown marks', () => {
    assert.equal(firstSentence('Use **bold** and `code` and [a link](https://x.y). More.'), 'Use bold and code and a link.');
  });
  it('returns the whole text when there is no sentence end', () => {
    assert.equal(firstSentence('no end here'), 'no end here');
  });
});

const SAMPLE = [
  '# Plan',
  '',
  'We will migrate in three steps. Details follow below.',
  '',
  '## Step one',
  '',
  'Back up the database first. Then verify the backup.',
  '',
  '```sh',
  'pg_dump everything',
  '```',
  '',
  '## Step two',
  '',
  '- Run the migration script.',
  '- Check the logs.',
].join('\n');

describe('extractiveSummary', () => {
  it('lists headings with the first sentence of each section', () => {
    const out = extractiveSummary(SAMPLE, 'bullets');
    const lines = out.split('\n');
    assert.ok(lines[0]?.startsWith('- **Plan**: We will migrate in three steps.'));
    assert.ok(out.includes('**Step one**: Back up the database first.'));
    assert.ok(out.includes('**Step two**: Run the migration script.'));
  });
  it('ignores code blocks', () => {
    assert.ok(!extractiveSummary(SAMPLE, 'bullets').includes('pg_dump'));
  });
  it('is capped at about 220 words and 10 bullets', () => {
    const big = Array.from({ length: 60 }, (_, i) => `## H${i}\n\nSentence number ${i} says something quite long and wordy here.`).join('\n\n');
    const words = extractiveSummary(big, 'bullets').split(/\s+/).length;
    assert.ok(words <= 225, `got ${words}`);
    assert.ok(extractiveSummary(big, 'bullets').split('\n').length <= 10);
  });
  it('short format is a paragraph of up to five sentences', () => {
    const out = extractiveSummary(SAMPLE, 'short');
    assert.ok(!out.includes('\n'));
    assert.ok(!out.startsWith('-'));
    assert.ok(out.startsWith('We will migrate in three steps.'));
    assert.ok(out.split(/(?<=[.!?])\s/).length <= 5);
  });
  it('works on plain paragraphs with no headings', () => {
    const out = extractiveSummary('One idea here. More on it.\n\nAnother idea. Extra.', 'bullets');
    // Two paragraphs give two bullets, so the second pass adds the next sentence of each.
    assert.equal(out, '- One idea here. More on it.\n- Another idea. Extra.');
  });
  it('samples more paragraphs when a reply has only one heading, so it is not a single bullet', () => {
    const md = [
      '## Claude responded:',
      '',
      'Hi Sam! The screenshot shows the extension loaded and running. The values are cut off at the edge.',
      '',
      'Here is a quick pass through the main features. Tell me which step misbehaves.',
      '',
      '- Draft saving: type a few lines and refresh the page.',
      '- Enter guard: press Enter and the bar should appear.',
      '- Accidental clear: select all and delete, then restore.',
      '- Attachments: paste a screenshot and a PDF, then send.',
      '- Replies: ask for something long and look for the button.',
      '',
      'If any step fails, paste the console error and I will write a fix.',
    ].join('\n');
    const lines = extractiveSummary(md, 'bullets').split('\n');
    assert.ok(lines.length >= 6, `got ${lines.length}: ${lines.join(' | ')}`);
    assert.ok(!lines.some((l) => /Hi Sam!\s*$/.test(l)), 'a greeting alone is not a bullet');
  });
  it('skips a greeting sentence when real text follows', () => {
    assert.equal(leadSentences('Hi Vraj! The build is green and ready.', 1), 'The build is green and ready.');
    assert.equal(leadSentences('Hello!', 1), 'Hello!');
    assert.ok(isFiller('Sure, here you go.'));
    assert.ok(!isFiller('Sure enough, the migration locks the orders table for the whole run.'));
  });
  it('returns an empty string for empty input', () => {
    assert.equal(extractiveSummary('   \n', 'bullets'), '');
  });
});

describe('prompts', () => {
  it('asks for action items only in bullet mode', () => {
    assert.ok(systemPrompt('bullets').includes('Action items'));
    assert.ok(!systemPrompt('short').includes('Action items'));
    assert.ok(systemPrompt('short').includes('5 to 8 sentences'));
    assert.ok(systemPrompt('bullets').includes('6 to 10'));
  });
  it('stripPreamble drops a lead-in line only', () => {
    assert.equal(stripPreamble('Here is a summary:\n- a\n- b'), '- a\n- b');
    assert.equal(stripPreamble('- a\n- b'), '- a\n- b');
    assert.equal(stripPreamble('Sure thing, it works fine.'), 'Sure thing, it works fine.');
  });
});
