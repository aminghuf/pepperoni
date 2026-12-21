import type { Candidate } from '../types';
import { squash } from '../util';

interface HFPaper {
  paper?: {
    id?: string;
    title?: string;
    summary?: string;
    upvotes?: number;
    githubRepo?: string;
    mediaUrls?: string[];
    authors?: { name?: string }[];
  };
  title?: string;
  summary?: string;
}

export function parseHFDaily(json: unknown): Candidate[] {
  if (!Array.isArray(json)) return [];
  const out: Candidate[] = [];
  for (const row of json as HFPaper[]) {
    const p = row.paper ?? {};
    const id = p.id ?? '';
    if (!/^\d{4}\.\d{4,5}$/.test(id)) continue;
    const img = (p.mediaUrls ?? []).find((u) => /\.(png|jpe?g|webp|gif)$/i.test(u)) ?? null;
    out.push({
      id,
      title: squash(p.title ?? row.title ?? ''),
      abstract: squash(p.summary ?? row.summary ?? ''),
      authors: (p.authors ?? []).map((a) => squash(a.name ?? '')).filter(Boolean),
      categories: [],
      announce_type: 'hf',
      hf_upvotes: p.upvotes ?? 0,
      code_url: p.githubRepo ?? null,
      thumb_url: img,
    });
  }
  return out;
}

export async function fetchHFDaily(dates: string[]): Promise<Candidate[]> {
  const all = new Map<string, Candidate>();
  for (const date of dates) {
    try {
      const res = await fetch(`https://huggingface.co/api/daily_papers?date=${date}&limit=100`, {
        headers: { 'User-Agent': 'feed.aminghuf.com research digest' },
      });
      if (!res.ok) continue;
      for (const c of parseHFDaily(await res.json())) {
        const prev = all.get(c.id);
        if (!prev || (c.hf_upvotes ?? 0) > (prev.hf_upvotes ?? 0)) all.set(c.id, c);
      }
    } catch { /* HF is optional */ }
  }
  return [...all.values()];
}

/** Merge HF signals into arXiv candidates; optionally add HF-only papers. */
export function mergeCandidates(arxiv: Candidate[], hf: Candidate[], addHFOnly: boolean): Candidate[] {
  const byId = new Map(arxiv.map((c) => [c.id, { ...c }]));
  for (const h of hf) {
    const c = byId.get(h.id);
    if (c) {
      c.hf_upvotes = h.hf_upvotes;
      c.code_url = c.code_url ?? h.code_url;
      c.thumb_url = c.thumb_url ?? h.thumb_url;
    } else if (addHFOnly && h.title && h.abstract) {
      byId.set(h.id, h);
    }
  }
  return [...byId.values()];
}
