import type { Env } from './types';
import type { Settings } from './settings';
import { sleep } from './util';

export interface Usage {
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  cost: number;
}

export interface ChatOpts {
  system: string;
  user: string;
  maxTokens: number;
  /** Used only in mock mode to fake an answer. */
  mock: () => unknown;
}

/** DeepSeek charges double in its peak windows (UTC, weekdays). */
export function isPeak(now: Date): boolean {
  const day = now.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = now.getUTCHours();
  return (h >= 1 && h < 4) || (h >= 6 && h < 10);
}

export function costOf(s: Settings, cached: number, miss: number, out: number, now = new Date()): number {
  const m = isPeak(now) ? s.peakMultiplier : 1;
  return ((cached * s.priceInHit + miss * s.priceInMiss + out * s.priceOut) * m) / 1e6;
}

export class LLMError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

/** One JSON-mode chat completion against DeepSeek, with retries. */
export async function chatJSON<T>(env: Env, s: Settings, opts: ChatOpts): Promise<{ data: T; usage: Usage }> {
  if (env.MOCK_LLM === '1') {
    return { data: opts.mock() as T, usage: { tokensIn: 0, tokensOut: 0, tokensCached: 0, cost: 0 } };
  }
  if (!env.DEEPSEEK_API_KEY) throw new LLMError('DEEPSEEK_API_KEY secret is not set', false);

  let sendThinking = true;
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(1000 * 2 ** attempt);
    const body: Record<string, unknown> = {
      model: s.model,
      messages: [
        { role: 'system', content: opts.system },
        { role: 'user', content: opts.user },
      ],
      response_format: { type: 'json_object' },
      max_tokens: opts.maxTokens,
      temperature: s.temperature,
      stream: false,
    };
    if (sendThinking) body.thinking = { type: s.thinking ? 'enabled' : 'disabled' };

    let res: Response;
    try {
      res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.DEEPSEEK_API_KEY}` },
        body: JSON.stringify(body),
      });
    } catch (e) {
      lastErr = e as Error;
      continue;
    }
    if (res.status === 400 && sendThinking) {
      const t = await res.text();
      if (/thinking/i.test(t)) { sendThinking = false; attempt--; continue; }
      throw new LLMError(`DeepSeek 400: ${t.slice(0, 300)}`, false);
    }
    if (res.status === 401 || res.status === 402) {
      throw new LLMError(`DeepSeek ${res.status}: ${(await res.text()).slice(0, 200)}`, false);
    }
    if (!res.ok) {
      lastErr = new LLMError(`DeepSeek ${res.status}: ${(await res.text()).slice(0, 200)}`, true);
      continue;
    }
    const json = (await res.json()) as {
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number };
    };
    const u = json.usage ?? {};
    const cached = u.prompt_cache_hit_tokens ?? 0;
    const miss = u.prompt_cache_miss_tokens ?? Math.max(0, (u.prompt_tokens ?? 0) - cached);
    const out = u.completion_tokens ?? 0;
    const usage: Usage = { tokensIn: cached + miss, tokensOut: out, tokensCached: cached, cost: costOf(s, cached, miss, out) };
    const content = json.choices?.[0]?.message?.content?.trim() ?? '';
    const parsed = extractJSON<T>(content);
    if (parsed !== null) return { data: parsed, usage };
    lastErr = new LLMError(`DeepSeek returned non-JSON (finish: ${json.choices?.[0]?.finish_reason})`, true);
  }
  throw lastErr ?? new LLMError('DeepSeek call failed', true);
}

export function extractJSON<T>(content: string): T | null {
  if (!content) return null;
  try { return JSON.parse(content) as T; } catch { /* fall through */ }
  const m = content.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]) as T; } catch { /* ignore */ } }
  return null;
}
