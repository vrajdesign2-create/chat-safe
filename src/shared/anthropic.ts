// The one place that talks to the Anthropic API. Called from the service worker (summaries) and
// from the settings page ("Test key"). Reply text is only ever sent from here.
import { stripPreamble, systemPrompt } from './tldr-logic';
import type { TldrFormat } from './types';

export const API_ORIGIN = 'https://api.anthropic.com/*';
const ENDPOINT = 'https://api.anthropic.com/v1/messages';
/** The API version header. The spec pins this value; change it here if Anthropic retires it. */
const API_VERSION = '2023-06-01';
const REQUEST_TIMEOUT_MS = 60_000;

/** Characters per request. Far below the model's context window, so chunking is rare. */
export const ANTHROPIC_CHUNK_CHARS = 60_000;

export class AnthropicError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'AnthropicError';
  }
}

interface MessagesResponse {
  content?: { type: string; text?: string }[];
  error?: { type?: string; message?: string };
}

async function callMessages(
  apiKey: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': API_VERSION,
        'content-type': 'application/json',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new AnthropicError('The Anthropic API did not answer within 60 seconds.', 0);
    }
    throw new AnthropicError(`Could not reach the Anthropic API (${err instanceof Error ? err.message : String(err)}).`, 0);
  } finally {
    clearTimeout(timer);
  }

  let data: MessagesResponse = {};
  try {
    data = (await res.json()) as MessagesResponse;
  } catch {
    // Non-JSON body: fall through to the status handling below.
  }
  if (!res.ok) {
    const detail = data.error?.message ? `: ${data.error.message}` : '';
    if (res.status === 401) throw new AnthropicError(`The API key was rejected (401)${detail}`, 401);
    if (res.status === 429) throw new AnthropicError(`Rate limited by the Anthropic API (429)${detail}`, 429);
    throw new AnthropicError(`Anthropic API error ${res.status}${detail}`, res.status);
  }
  const text = (data.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
  if (text.trim() === '') throw new AnthropicError('The Anthropic API returned an empty answer.', res.status);
  return text;
}

export async function summarizeWithAnthropic(
  opts: { apiKey: string; model: string; text: string; format: TldrFormat },
  fetchImpl?: typeof fetch,
): Promise<string> {
  const out = await callMessages(
    opts.apiKey,
    {
      model: opts.model,
      max_tokens: 1200,
      system: systemPrompt(opts.format),
      messages: [{ role: 'user', content: opts.text }],
    },
    fetchImpl,
  );
  return stripPreamble(out);
}

/** A tiny request that proves the key, model and permission work. Sends no user text. */
export async function testAnthropicKey(
  apiKey: string,
  model: string,
  fetchImpl?: typeof fetch,
): Promise<void> {
  await callMessages(
    apiKey,
    { model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply with the single word: ok' }] },
    fetchImpl,
  );
}
