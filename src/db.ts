import type { Env, Interest, Item, ItemRow, RunRow, Summary } from './types';
import { parseJSON } from './util';
import { DEFAULT_INTERESTS } from './settings';

export function toItem(r: ItemRow): Item {
  const { embedding: _e, ...rest } = r;
  return {
    ...rest,
    authors: parseJSON<string[]>(r.authors, []),
    categories: parseJSON<string[]>(r.categories, []),
    summary: parseJSON<Summary | null>(r.summary, null),
  };
}

const ITEM_COLS = 'id, run_date, rank, status, attempts, deep, title, abstract, authors, categories, hf_upvotes, code_url, thumb_url, score_sim, score_llm, score, topic, reason, summary, NULL AS embedding, model, prompt_version, created_at, kind, year, citations';

export async function itemsForDate(env: Env, date: string): Promise<Item[]> {
  const r = await env.DB.prepare(`SELECT ${ITEM_COLS} FROM items WHERE run_date = ? AND status != 'pending' ORDER BY rank`).bind(date).all<ItemRow>();
  return (r.results ?? []).map(toItem);
}

export async function getItem(env: Env, id: string): Promise<Item | null> {
  const r = await env.DB.prepare(`SELECT ${ITEM_COLS} FROM items WHERE id = ?`).bind(id).first<ItemRow>();
  return r ? toItem(r) : null;
}

export async function latestDate(env: Env): Promise<string | null> {
  const r = await env.DB.prepare(`SELECT run_date FROM items WHERE status != 'pending' ORDER BY run_date DESC LIMIT 1`).first<{ run_date: string }>();
  return r?.run_date ?? null;
}

export async function adjacentDates(env: Env, date: string): Promise<{ prev: string | null; next: string | null }> {
  const [p, n] = await env.DB.batch([
    env.DB.prepare(`SELECT run_date FROM items WHERE run_date < ? AND status != 'pending' ORDER BY run_date DESC LIMIT 1`).bind(date),
    env.DB.prepare(`SELECT run_date FROM items WHERE run_date > ? AND status != 'pending' ORDER BY run_date ASC LIMIT 1`).bind(date),
  ]);
  return {
    prev: (p.results?.[0] as { run_date: string } | undefined)?.run_date ?? null,
    next: (n.results?.[0] as { run_date: string } | undefined)?.run_date ?? null,
  };
}

export async function archiveDays(env: Env, limit = 120): Promise<{ run_date: string; n: number; top: string }[]> {
  const r = await env.DB.prepare(
    `SELECT run_date, COUNT(*) AS n,
       (SELECT title FROM items i2 WHERE i2.run_date = items.run_date ORDER BY rank LIMIT 1) AS top
     FROM items WHERE status != 'pending' GROUP BY run_date ORDER BY run_date DESC LIMIT ?`,
  ).bind(limit).all<{ run_date: string; n: number; top: string }>();
  return r.results ?? [];
}

export async function searchItems(env: Env, q: string): Promise<Item[]> {
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const r = await env.DB.prepare(
    `SELECT ${ITEM_COLS} FROM items WHERE status != 'pending' AND (title LIKE ?1 OR abstract LIKE ?1 OR summary LIKE ?1 OR topic LIKE ?1)
     ORDER BY run_date DESC, rank LIMIT 50`,
  ).bind(like).all<ItemRow>();
  return (r.results ?? []).map(toItem);
}

export async function getInterests(env: Env): Promise<Interest[]> {
  const r = await env.DB.prepare('SELECT * FROM interests ORDER BY kind, weight DESC, id').all<Interest>();
  return r.results ?? [];
}

/** First boot: seed the default interest profile. */
export async function ensureInterests(env: Env): Promise<void> {
  const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM interests').first<{ n: number }>();
  if ((c?.n ?? 0) > 0) return;
  await env.DB.batch(DEFAULT_INTERESTS.map((i) => env.DB.prepare(
    'INSERT INTO interests (kind, label, description, weight) VALUES (?, ?, ?, ?)',
  ).bind(i.kind, i.label, i.description, i.weight)));
}

export async function getRun(env: Env, date: string): Promise<RunRow | null> {
  return env.DB.prepare('SELECT * FROM runs WHERE run_date = ?').bind(date).first<RunRow>();
}

export async function recentRuns(env: Env, limit = 14): Promise<RunRow[]> {
  const r = await env.DB.prepare('SELECT * FROM runs ORDER BY run_date DESC LIMIT ?').bind(limit).all<RunRow>();
  return r.results ?? [];
}

export async function feedbackMap(env: Env, ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const q = `SELECT item_id, signal FROM feedback WHERE item_id IN (${ids.map(() => '?').join(',')})`;
  const r = await env.DB.prepare(q).bind(...ids).all<{ item_id: string; signal: number }>();
  return new Map((r.results ?? []).map((x) => [x.item_id, x.signal]));
}

export async function latestWeekly(env: Env, onOrBefore?: string) {
  const r = onOrBefore
    ? await env.DB.prepare('SELECT * FROM weekly WHERE week_end <= ? ORDER BY week_end DESC LIMIT 1').bind(onOrBefore).first<{ week_end: string; content: string }>()
    : await env.DB.prepare('SELECT * FROM weekly ORDER BY week_end DESC LIMIT 1').first<{ week_end: string; content: string }>();
  return r;
}
