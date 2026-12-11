// Produces a TL;DR: Anthropic API (if enabled), Chrome's on-device Summarizer, or a quick extract.
// Chrome's Summarizer is a Window API, so it is called from here (the content script), not from
// the service worker, where it does not exist.
import { summarizeRemote } from '../shared/messaging';
import {
  canAutoRun,
  extractiveSummary,
  planEngines,
  stripPreamble,
  summarizeLong,
  type ChromeAvailability,
} from '../shared/tldr-logic';
import type { Settings, Tldr, TldrFormat, TldrSource } from '../shared/types';
import { warn } from '../shared/util';

/** Sent to the API per request. Mirrors ANTHROPIC_CHUNK_CHARS without importing the API module. */
const API_CHUNK_CHARS = 60_000;
/** Used when Chrome does not report an input quota. About 4000 tokens of English. */
const CHROME_DEFAULT_CHUNK_CHARS = 9000;
const CHROME_TOKEN_CHARS = 3;

// ---- Chrome Summarizer (typed locally; the DOM lib in this project does not know it yet) ----

interface ChromeSummarizer {
  summarize(text: string, options?: { context?: string }): Promise<string>;
  inputQuota?: number;
  destroy?: () => void;
}
interface ChromeSummarizerStatic {
  availability(options?: Record<string, unknown>): Promise<string>;
  create(options?: Record<string, unknown>): Promise<ChromeSummarizer>;
}

function chromeApi(): ChromeSummarizerStatic | null {
  const s = (globalThis as { Summarizer?: ChromeSummarizerStatic }).Summarizer;
  return s ?? null;
}

export async function chromeAvailability(): Promise<ChromeAvailability> {
  const api = chromeApi();
  if (!api) return 'unsupported';
  try {
    const a = await api.availability();
    if (a === 'available' || a === 'downloadable' || a === 'downloading') return a;
    return 'unavailable';
  } catch (err) {
    warn('Summarizer.availability failed:', err);
    return 'unavailable';
  }
}

async function runChrome(text: string, format: TldrFormat, onProgress: (msg: string) => void): Promise<string> {
  const api = chromeApi();
  if (!api) {
    throw new Error('Chrome\'s on-device summarizer is not available here (needs Chrome 138 or newer on desktop).');
  }
  // create() must run soon after the click that started this: a model download needs user activation.
  const base = {
    type: format === 'bullets' ? 'key-points' : 'tldr',
    format: 'markdown',
    length: 'long',
    sharedContext: 'A reply written by an AI assistant to a user in a chat.',
    monitor(m: EventTarget) {
      m.addEventListener('downloadprogress', (e) => {
        const loaded = Number((e as Event & { loaded?: number }).loaded ?? 0);
        onProgress(`Downloading on-device model, ${Math.round(Math.min(1, Math.max(0, loaded)) * 100)}%`);
      });
    },
  };
  let summarizer: ChromeSummarizer;
  try {
    summarizer = await api.create({ ...base, outputLanguage: 'en', expectedInputLanguages: ['en'] });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      throw new Error('Chrome needs a click to download the on-device model. Click TL;DR to start it.');
    }
    // Some versions reject the language options: try once without them.
    summarizer = await api.create(base);
  }
  try {
    onProgress('Summarizing on this device...');
    const chunk = summarizer.inputQuota ? Math.max(1000, Math.floor(summarizer.inputQuota * CHROME_TOKEN_CHARS * 0.8)) : CHROME_DEFAULT_CHUNK_CHARS;
    return stripPreamble(await summarizeLong(text, chunk, (part) => summarizer.summarize(part)));
  } finally {
    summarizer.destroy?.();
  }
}

// ---- orchestration ----

export interface TldrResult {
  tldr: Tldr;
  /** Why a better engine was skipped, shown next to the result. */
  note: string;
}

const LABEL: Record<TldrSource, string> = {
  chrome: 'Chrome on-device summarizer',
  anthropic: 'Anthropic API',
  extractive: 'Quick extract',
};

export function sourceLabel(source: TldrSource): string {
  return LABEL[source];
}

/** The engines that would be tried, in order, for the current settings. */
export function enginePlan(settings: Settings): TldrSource[] {
  return planEngines(settings.tldrEngine, settings.anthropicApiKey.trim() !== '');
}

/** True when an automatic summary can run without a click (so it does not stall on a model download). */
export async function autoRunnable(settings: Settings): Promise<boolean> {
  const plan = enginePlan(settings);
  return canAutoRun(plan, plan[0] === 'chrome' ? await chromeAvailability() : 'available');
}

export async function generateTldr(
  text: string,
  settings: Settings,
  onProgress: (msg: string) => void,
): Promise<TldrResult> {
  const format = settings.tldrFormat;
  const problems: string[] = [];
  for (const engine of enginePlan(settings)) {
    try {
      let out: string;
      if (engine === 'anthropic') {
        onProgress('Summarizing with the Anthropic API...');
        out = stripPreamble(await summarizeLong(text, API_CHUNK_CHARS, (part) => summarizeRemote(part, format)));
      } else if (engine === 'chrome') {
        out = await runChrome(text, format, onProgress);
      } else {
        out = extractiveSummary(text, format);
      }
      if (out.trim() === '') throw new Error('it returned nothing');
      const tail = engine === 'extractive' && problems.length > 0 ? ' Showing a quick extract instead.' : '';
      return { tldr: { text: out.trim(), source: engine, at: Date.now() }, note: problems.join(' ') + tail };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warn(`${engine} summary failed:`, err);
      problems.push(`${LABEL[engine]}: ${msg.replace(/\.$/, '')}.`);
    }
  }
  // Only reachable when even the extract is empty (a reply with nothing but code).
  throw new Error(problems.join(' ') || 'There is nothing to summarize in this reply.');
}
