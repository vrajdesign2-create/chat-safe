// Pure helpers for TL;DR: engine choice, chunking, the quick extract, prompts. No DOM, so unit tested.
import type { TldrEngine, TldrFormat, TldrSource } from './types';

/** Engines to try, in order. The quick extract is always last so a summary is always produced. */
export function planEngines(engine: TldrEngine, hasApiKey: boolean): TldrSource[] {
  switch (engine) {
    case 'extractive':
      return ['extractive'];
    case 'chrome':
      return ['chrome', 'extractive'];
    case 'anthropic':
      return ['anthropic', 'extractive'];
    case 'auto':
      return hasApiKey ? ['anthropic', 'chrome', 'extractive'] : ['chrome', 'extractive'];
  }
}

export type ChromeAvailability = 'unsupported' | 'unavailable' | 'downloadable' | 'downloading' | 'available';

/**
 * Automatic summaries have no user click, and Chrome only starts a model download after one.
 * So an automatic run is allowed only when the first real engine can work without a click.
 */
export function canAutoRun(chain: TldrSource[], chrome: ChromeAvailability): boolean {
  const first = chain[0];
  if (first === 'extractive' || first === 'anthropic') return true;
  if (first === 'chrome') return chrome === 'available' || chrome === 'unsupported' || chrome === 'unavailable';
  return false;
}

/** Splits at paragraph breaks into pieces of at most maxChars (a single huge paragraph is cut hard). */
export function splitIntoChunks(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let current = '';
  const push = (): void => {
    if (current.trim() !== '') chunks.push(current);
    current = '';
  };
  for (const para of text.split(/\n{2,}/)) {
    if (para.length > maxChars) {
      push();
      for (let i = 0; i < para.length; i += maxChars) chunks.push(para.slice(i, i + maxChars));
      continue;
    }
    if (current !== '' && current.length + para.length + 2 > maxChars) push();
    current = current === '' ? para : `${current}\n\n${para}`;
  }
  push();
  return chunks;
}

/**
 * Summarizes text that may be longer than one request allows: each chunk is summarized, then the
 * summaries are summarized again, until it fits. Depth is capped so a misbehaving engine that
 * returns longer text than it received cannot loop forever.
 */
export async function summarizeLong(
  text: string,
  maxChars: number,
  summarize: (chunk: string) => Promise<string>,
  depth = 0,
): Promise<string> {
  if (text.length <= maxChars || depth >= 3) return summarize(text.length <= maxChars ? text : text.slice(0, maxChars));
  const parts: string[] = [];
  for (const chunk of splitIntoChunks(text, maxChars)) parts.push((await summarize(chunk)).trim());
  const joined = parts.join('\n\n');
  if (joined.length >= text.length) return summarize(joined.slice(0, maxChars)); // no progress: stop here
  return summarizeLong(joined, maxChars, summarize, depth + 1);
}

// ---- quick extract ----

const EXTRACT_WORD_CAP = 220;
const EXTRACT_MAX_BULLETS = 10;
const EXTRACT_MIN_BULLETS = 6;
const EXTRACT_MAX_SENTENCES = 5;

function wordCount(s: string): number {
  return s.trim() === '' ? 0 : s.trim().split(/\s+/).length;
}

function stripInline(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|$|[.,;:!?])/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** First sentence of a paragraph. Keeps "e.g." and decimals together by requiring a capital or end after the dot. */
export function firstSentence(paragraph: string): string {
  const s = stripInline(paragraph);
  const m = s.match(/^.*?[.!?](?=\s+[A-Z0-9"'(\[]|$)/);
  const sentence = (m ? m[0] : s).trim();
  return sentence;
}

/** A short opener like "Hi Sam!" or "Sure, here you go." that says nothing about the content. */
export function isFiller(sentence: string): boolean {
  const words = sentence.trim().split(/\s+/).length;
  return words <= 5 && /^(hi|hello|hey|hola|namaste|greetings|good (morning|afternoon|evening)|sure|certainly|absolutely|of course|great|thanks|thank you|okay|ok|alright|happy to help)\b/i.test(sentence.trim());
}

/** The first n sentences of a paragraph, joined, skipping a greeting when real text follows it. */
export function leadSentences(paragraph: string, n: number): string {
  let rest = stripInline(paragraph);
  const all: string[] = [];
  while (rest !== '' && all.length < n + 2) {
    const first = firstSentence(rest);
    if (!first) break;
    all.push(first);
    rest = rest.slice(first.length).trim();
  }
  const useful = all.filter((s) => !isFiller(s));
  return (useful.length > 0 ? useful : all).slice(0, n).join(' ');
}

interface Section {
  heading: string;
  paragraphs: string[];
}

function parseSections(markdown: string): Section[] {
  const sections: Section[] = [{ heading: '', paragraphs: [] }];
  let inFence = false;
  let para: string[] = [];
  const flush = (): void => {
    const joined = para.join(' ').trim();
    if (joined !== '') sections[sections.length - 1]?.paragraphs.push(joined);
    para = [];
  };
  for (const raw of markdown.split('\n')) {
    const line = raw.trimEnd();
    if (/^\s*```/.test(line)) {
      flush();
      inFence = !inFence;
      continue;
    }
    if (inFence) continue; // code is not summarized
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flush();
      sections.push({ heading: stripInline(heading[1] ?? ''), paragraphs: [] });
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line) || /^\s*\|/.test(line)) {
      flush(); // rules and tables are skipped
      continue;
    }
    // A list item or numbered item starts its own paragraph so each one can be sampled.
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      para.push(line.replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
      flush();
      continue;
    }
    para.push(line.replace(/^\s*>\s?/, ''));
  }
  flush();
  return sections.filter((s) => s.heading !== '' || s.paragraphs.length > 0);
}

/**
 * Headings plus the first sentence of each section, about 220 words and 10 bullets at most. With
 * the "short" format it is a plain paragraph of up to five sentences instead of bullets.
 */
export function extractiveSummary(markdown: string, format: TldrFormat): string {
  const sections = parseSections(markdown);
  if (sections.length === 0) return '';

  if (format === 'short') {
    const sentences: string[] = [];
    for (const s of sections) {
      const first = s.paragraphs[0];
      if (first) {
        const sentence = firstSentence(first);
        if (sentence) sentences.push(sentence);
      }
      if (sentences.length >= EXTRACT_MAX_SENTENCES) break;
    }
    let out = '';
    for (const s of sentences) {
      if (wordCount(`${out} ${s}`) > EXTRACT_WORD_CAP) break;
      out = out === '' ? s : `${out} ${s}`;
    }
    return out || truncateWords(sentences[0] ?? '', EXTRACT_WORD_CAP);
  }

  // One sentence per section first. A short reply gives few bullets that way, so try again with
  // two sentences each (the word and bullet caps still apply).
  const depth = sampleDepth(sections);
  const one = bulletLines(sections, 1, depth);
  if (one.length >= EXTRACT_MIN_BULLETS) return one.join('\n');
  const two = bulletLines(sections, 2, depth);
  return two.join('\n');
}

/**
 * How many paragraphs to take from each headed section. One is enough for a reply with many
 * sections. A reply with a single heading (or none worth naming) needs more, or the whole message
 * collapses into one bullet.
 */
function sampleDepth(sections: Section[]): number {
  const total = (k: number): number =>
    sections.reduce((n, s) => n + (s.heading ? Math.max(1, Math.min(k, s.paragraphs.length)) : s.paragraphs.length), 0);
  let k = 1;
  while (k < 12 && total(k) < EXTRACT_MIN_BULLETS) k++;
  return k;
}

function bulletLines(sections: Section[], perParagraph: number, paragraphsPerSection = 1): string[] {
  const bullets: string[] = [];
  let words = 0;
  let full = false;
  for (const s of sections) {
    // A section with a heading is represented by its first sentence. Text before any heading
    // has nothing to name it, so each of its paragraphs is sampled.
    const sampled = s.heading ? s.paragraphs.slice(0, paragraphsPerSection) : s.paragraphs;
    const lines: string[] = [];
    if (sampled.length === 0) lines.push(`**${s.heading}**`);
    sampled.forEach((p, i) => {
      const sentence = leadSentences(p, perParagraph);
      if (!sentence) return;
      lines.push(s.heading && i === 0 ? `**${s.heading}**: ${sentence}` : sentence);
    });
    for (const line of lines) {
      const w = wordCount(line);
      if (bullets.length >= EXTRACT_MAX_BULLETS) {
        full = true;
        break;
      }
      if (words + w > EXTRACT_WORD_CAP) {
        if (bullets.length === 0) bullets.push(`- ${truncateWords(line, EXTRACT_WORD_CAP)}`);
        full = true;
        break;
      }
      bullets.push(`- ${line}`);
      words += w;
    }
    if (full) break;
  }
  return bullets;
}

export function truncateWords(s: string, max: number): string {
  const words = s.trim().split(/\s+/);
  return words.length <= max ? s.trim() : `${words.slice(0, max).join(' ')}...`;
}

// ---- model prompts ----

export function systemPrompt(format: TldrFormat): string {
  const shape =
    format === 'bullets'
      ? 'Write 6 to 10 markdown bullets, each starting with "- ". Each bullet is one complete sentence. Walk through the whole message in order so that someone who reads only the summary understands everything important in it: the main answer or conclusion, the reasoning or steps behind it, key facts, names, numbers and caveats. Do not skip a major section. If the message contains action items or next steps, add them at the end under a line "Action items:" as bullets.'
      : 'Write one paragraph of 5 to 8 sentences that explains the whole message in order: the main answer, the reasoning or steps behind it, key facts, names, numbers and caveats.';
  return (
    'You summarize a message that an AI assistant wrote to a user. Be faithful to the message: ' +
    'do not add facts, opinions or advice that are not in it. ' +
    `${shape} Reply in the same language as the message. Output only the summary, with no preamble and no closing remark.`
  );
}

/** Removes a leading "Here is a summary:" style line that models sometimes add despite instructions. */
export function stripPreamble(s: string): string {
  const lines = s.trim().split('\n');
  const first = lines[0] ?? '';
  if (lines.length > 1 && /^(here('| i)s|here is|sure|summary|tl;?dr)\b.*:\s*$/i.test(first.trim())) {
    return lines.slice(1).join('\n').trim();
  }
  return s.trim();
}
