import type { Candidate } from '../types';
import { sleep, squash } from '../util';

export interface ClassicCandidate extends Candidate {
  year: number;
  citations: number;
}

interface OAWork {
  title?: string;
  publication_year?: number;
  cited_by_count?: number;
  ids?: { arxiv?: string };
  authorships?: { author?: { display_name?: string } }[];
  abstract_inverted_index?: Record<string, number[]> | null;
}

/** OpenAlex stores abstracts as {word: [positions]}; rebuild the text. */
export function rebuildAbstract(inv: Record<string, number[]> | null | undefined): string {
  if (!inv) return '';
  const words: string[] = [];
  for (const [w, positions] of Object.entries(inv)) for (const p of positions) words[p] = w;
  return squash(words.filter(Boolean).join(' '));
}

export function parseOpenAlex(json: unknown): ClassicCandidate[] {
  const results = (json as { results?: OAWork[] })?.results ?? [];
  const out: ClassicCandidate[] = [];
  for (const w of results) {
    const id = w.ids?.arxiv?.match(/abs\/(\d{4}\.\d{4,5})/)?.[1];
    const abstract = rebuildAbstract(w.abstract_inverted_index);
    if (!id || !w.title || abstract.length < 100) continue;
    out.push({
      id,
      title: squash(w.title),
      abstract,
      authors: (w.authorships ?? []).map((a) => squash(a.author?.display_name ?? '')).filter(Boolean),
      categories: [],
      announce_type: 'classic',
      year: w.publication_year ?? 0,
      citations: w.cited_by_count ?? 0,
    });
  }
  return out;
}

/**
 * Well-cited arXiv papers matching a topic, from OpenAlex (relevance-ranked, then
 * filtered by citations and age). A free OpenAlex key gives its own daily budget;
 * without one, requests share the network's small keyless budget.
 */
export async function searchClassics(
  query: string,
  opts: { fromYear: number; toYear: number; minCitations: number; apiKey?: string; perPage?: number },
): Promise<ClassicCandidate[]> {
  const params = new URLSearchParams({
    search: query,
    filter: `publication_year:${opts.fromYear}-${opts.toYear},cited_by_count:>${opts.minCitations - 1},indexed_in:arxiv`,
    per_page: String(opts.perPage ?? 25),
    select: 'title,publication_year,cited_by_count,ids,authorships,abstract_inverted_index',
  });
  if (opts.apiKey) params.set('api_key', opts.apiKey);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://api.openalex.org/works?${params}`, { headers: { 'User-Agent': 'feed.aminghuf.com research digest' } });
    if (res.status === 429) {
      const body = await res.text();
      if (/daily_budget/.test(body)) throw new Error('OpenAlex daily budget used up (add a free OPENALEX_API_KEY)');
      await sleep(1500 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`OpenAlex ${res.status}`);
    return parseOpenAlex(await res.json());
  }
  throw new Error('OpenAlex rate limit');
}
