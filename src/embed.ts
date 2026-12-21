import type { Env } from './types';
import { normalize, roundVec, type Vec } from './rank';

export const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

/** Deterministic pseudo-embedding for local development (MOCK_AI=1). */
export function mockEmbed(text: string, dims = 64): Vec {
  const v = new Array(dims).fill(0);
  const words = text.toLowerCase().replace(QUERY_PREFIX.toLowerCase(), '').match(/[a-z]{3,}/g) ?? [];
  for (const w of words) {
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619) >>> 0;
    v[h % dims] += 1;
  }
  return normalize(v);
}

export async function embedTexts(env: Env, model: string, texts: string[]): Promise<Vec[]> {
  if (!texts.length) return [];
  if (env.MOCK_AI === '1') return texts.map((t) => roundVec(mockEmbed(t)));
  const out: Vec[] = [];
  for (let i = 0; i < texts.length; i += 100) {
    const batch = texts.slice(i, i + 100).map((t) => t.slice(0, 2000));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = (await (env.AI as any).run(model, { text: batch })) as { data: number[][] };
    if (!res?.data || res.data.length !== batch.length) throw new Error('Embedding response malformed');
    for (const v of res.data) out.push(roundVec(v));
  }
  return out;
}

export function paperText(title: string, abstract: string): string {
  return `${title}. ${abstract}`;
}
