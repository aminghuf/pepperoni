/** Pure ranking maths: no I/O, unit-tested. */

export type Vec = number[];

export function dot(a: Vec, b: Vec): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function norm(a: Vec): number {
  return Math.sqrt(dot(a, a));
}

export function cosine(a: Vec, b: Vec): number {
  const n = norm(a) * norm(b);
  return n === 0 ? 0 : dot(a, b) / n;
}

export function normalize(a: Vec): Vec {
  const n = norm(a);
  return n === 0 ? a : a.map((x) => x / n);
}

export function centroid(vs: Vec[]): Vec | null {
  if (!vs.length) return null;
  const out = new Array(vs[0].length).fill(0);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i] += v[i];
  return normalize(out);
}

export interface Profile {
  topics: { label: string; vec: Vec; weight: number }[];
  seeds: { label: string; vec: Vec }[];
  excludes: { label: string; vec: Vec }[];
  liked: Vec | null;
  disliked: Vec | null;
  /** Centroid of recently featured papers: the neutral point for feedback. */
  baseline: Vec | null;
  feedbackWeight: number;
}

export interface Scored {
  sim: number;
  topic: string | null;
}

/**
 * Relevance of one paper embedding to the profile.
 * Interests are embedded as retrieval queries, papers as passages, so all
 * interest similarities share one scale. Feedback uses a difference of two
 * passage-passage similarities, which cancels their common offset.
 */
export function scorePaper(v: Vec, p: Profile, hfUpvotes = 0): Scored {
  let best = -1;
  let topic: string | null = null;
  for (const t of p.topics) {
    const s = cosine(v, t.vec) * (0.85 + 0.15 * t.weight);
    if (s > best) { best = s; topic = t.label; }
  }
  for (const sd of p.seeds) {
    const s = cosine(v, sd.vec);
    if (s > best) { best = s; topic = sd.label; }
  }
  if (best < 0) best = 0;
  let sim = best;
  if (p.liked || p.disliked) {
    // Contrast against the average featured paper (or the other pole), so only
    // papers *more* like your 👍 than usual go up, and *more* like your 👎 go down.
    const base = p.baseline ? cosine(v, p.baseline) : 0.5;
    const l = p.liked ? cosine(v, p.liked) : base;
    const d = p.disliked ? cosine(v, p.disliked) : base;
    sim += p.feedbackWeight * (l - d);
  }
  let maxEx = 0;
  for (const e of p.excludes) maxEx = Math.max(maxEx, cosine(v, e.vec));
  if (maxEx > 0.55) sim -= (maxEx - 0.55) * 1.5;
  if (hfUpvotes > 0) sim += Math.min(0.05, 0.01 * Math.log2(1 + hfUpvotes));
  return { sim, topic };
}

/** Combine re-ranker scores (0-10) with embedding similarity. */
export function blendScores(items: { id: string; sim: number; llm: number }[]): Map<string, number> {
  const sims = items.map((i) => i.sim);
  const lo = Math.min(...sims);
  const hi = Math.max(...sims);
  const out = new Map<string, number>();
  for (const i of items) {
    const simN = hi > lo ? (i.sim - lo) / (hi - lo) : 1;
    out.set(i.id, 0.65 * (i.llm / 10) + 0.35 * simN);
  }
  return out;
}

/** Maximal marginal relevance: high scores, but not ten papers on one idea. */
export function mmrSelect<T extends { id: string; score: number; vec: Vec }>(items: T[], k: number, lambda: number): T[] {
  const left = [...items].sort((a, b) => b.score - a.score);
  const chosen: T[] = [];
  while (chosen.length < k && left.length) {
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < left.length; i++) {
      const redundancy = chosen.length ? Math.max(...chosen.map((c) => cosine(left[i].vec, c.vec))) : 0;
      const val = lambda * left[i].score - (1 - lambda) * redundancy;
      if (val > bestVal) { bestVal = val; bestIdx = i; }
    }
    chosen.push(left.splice(bestIdx, 1)[0]);
  }
  return chosen;
}

export function roundVec(v: Vec): Vec {
  return v.map((x) => Math.round(x * 1e4) / 1e4);
}
