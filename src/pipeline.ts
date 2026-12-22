import type { Candidate, Env, Interest, RunRow } from './types';
import { getSettings, bumpCache, type Settings } from './settings';
import { fetchArxivListing, fetchArxivFullText, fetchArxivByWindow, parseArxivRss } from './sources/arxiv';
import { FIXTURE_RSS } from './sources/fixture';
import { fetchHFDaily, mergeCandidates } from './sources/hf';
import { searchClassics, type ClassicCandidate } from './sources/openalex';
import { embedTexts, paperText, QUERY_PREFIX } from './embed';
import { blendScores, centroid, mmrSelect, scorePaper, type Profile, type Vec } from './rank';
import { chatJSON, type Usage } from './llm';
import {
  PROMPT_VERSION, profileText, rerankSystem, rerankUser, mockRerank,
  summarySystem, summaryUser, normalizeSummary, mockSummary,
  weeklySystem, weeklyUser, mockWeekly, type WeeklyContent,
} from './prompts';
import { ensureInterests, getInterests, getRun, itemsForDate } from './db';
import { addDays, localParts, parseJSON, pool } from './util';
import { sendEmailDigest } from './deliver/email';
import { sendTelegramChannel, sendTelegramDigest } from './deliver/telegram';
import { publishArticle, type Article } from './deliver/telegraph';

export type Stage = 'fetch' | 'embed' | 'rerank' | 'classics' | 'summarize' | 'weekly' | 'deliver' | 'done';
export const STAGES: Stage[] = ['fetch', 'embed', 'rerank', 'classics', 'summarize', 'weekly', 'deliver', 'done'];

interface Stats {
  feedDate?: string;
  fetched?: number;
  hf?: number;
  candidates?: number;
  embedded?: number;
  selected?: number;
  summarized?: number;
  failedSummaries?: number;
  weekly?: boolean;
  delivery?: Record<string, { status: 'sent' | 'failed' | 'skipped'; tries: number; error?: string }>;
  rerankFallback?: boolean;
  fetchTries?: number;
  retryAt?: string;
  /** Edition for a past day, built from the arXiv API instead of the RSS feed. */
  backfill?: boolean;
  classics?: number;
  telegraph?: Article;
  hfFallback?: boolean;
}

interface Ctx {
  env: Env;
  s: Settings;
  date: string;
  run: RunRow;
  stats: Stats;
  log: { t: string; m: string }[];
  deadline: number;
  stop: boolean;
  force: boolean;
  profile?: string;
}

export interface TickResult {
  runDate: string;
  status: string;
  stage: string;
  stats: Stats;
  cost: number;
  busy?: boolean;
  error?: string | null;
}

const MAX_ERRORS = 6;
/** arXiv's feed can update late: keep checking every 30 minutes for up to 6 hours. */
const MAX_FETCH_TRIES = 12;
/** A real weekday listing has hundreds of new papers; fewer means arXiv is mid-update. */
const MIN_FRESH = 25;
const FETCH_RETRY_MS = 30 * 60_000;

function log(ctx: Ctx, m: string) {
  ctx.log.push({ t: new Date().toISOString(), m });
  if (ctx.log.length > 120) ctx.log.splice(0, ctx.log.length - 120);
  console.log(`[run ${ctx.date}] ${m}`);
}

async function save(ctx: Ctx, extra: Partial<RunRow> = {}) {
  Object.assign(ctx.run, extra);
  const r = ctx.run;
  await ctx.env.DB.prepare(
    `UPDATE runs SET status=?, stage=?, attempts=?, stats=?, log=?, error=?, tokens_in=?, tokens_out=?, tokens_cached=?, cost_usd=?,
       finished_at=?, updated_at=datetime('now') WHERE run_date=?`,
  ).bind(r.status, r.stage, r.attempts, JSON.stringify(ctx.stats), JSON.stringify(ctx.log), r.error,
    r.tokens_in, r.tokens_out, r.tokens_cached, r.cost_usd, r.finished_at, ctx.date).run();
}

function addUsage(ctx: Ctx, u: Usage) {
  ctx.run.tokens_in += u.tokensIn;
  ctx.run.tokens_out += u.tokensOut;
  ctx.run.tokens_cached += u.tokensCached;
  ctx.run.cost_usd = Math.round((ctx.run.cost_usd + u.cost) * 1e6) / 1e6;
}

const timeLeft = (ctx: Ctx) => ctx.deadline - Date.now();

/**
 * Advance today's run by as much work as fits in the time budget.
 * Safe to call any time and concurrently: a lease keeps one tick working at once.
 */
/**
 * force: start today's run even before the scheduled time.
 * skipWait: also skip a pending "check arXiv again later" wait (one explicit Run now click).
 */
export async function tick(env: Env, opts: { budgetMs: number; force?: boolean; skipWait?: boolean; now?: Date; date?: string }): Promise<TickResult | null> {
  const now = opts.now ?? new Date();
  const s = await getSettings(env, true);
  const lp = localParts(now, s.timezone);
  const date = opts.date ?? lp.date;
  await ensureInterests(env);

  let run = await getRun(env, date);
  if (!run) {
    const due = lp.hour * 60 + lp.minute >= s.runHour * 60 + s.runMinute;
    if (!due && !opts.force) return null;
    await env.DB.prepare(`INSERT OR IGNORE INTO runs (run_date, status, stage, started_at) VALUES (?, 'running', 'fetch', datetime('now'))`).bind(date).run();
    run = (await getRun(env, date))!;
  }
  if (['done', 'skipped', 'failed'].includes(run.status)) return result(run);
  const retryAt = parseJSON<Stats>(run.stats, {}).retryAt;
  if (run.status === 'pending' && retryAt && retryAt > now.toISOString() && !opts.skipWait) return result(run);

  const leaseUntil = new Date(Date.now() + opts.budgetMs + 60_000).toISOString();
  const got = await env.DB.prepare(
    `UPDATE runs SET lease_until = ? WHERE run_date = ? AND (lease_until IS NULL OR lease_until < ?)`,
  ).bind(leaseUntil, date, new Date().toISOString()).run();
  if (!got.meta.changes) return { ...result(run), busy: true };

  const ctx: Ctx = {
    env, s, date, run,
    stats: parseJSON<Stats>(run.stats, {}),
    log: parseJSON(run.log, []),
    deadline: Date.now() + opts.budgetMs,
    stop: false,
    force: Boolean(opts.force),
  };
  if (ctx.run.status === 'pending') ctx.run.status = 'running';

  try {
    while (!ctx.stop && timeLeft(ctx) > 0 && ctx.run.status === 'running') {
      const stage = ctx.run.stage as Stage;
      let next: Stage;
      try {
        next = await HANDLERS[stage](ctx);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        ctx.run.attempts += 1;
        log(ctx, `Error in ${stage} (attempt ${ctx.run.attempts}/${MAX_ERRORS}): ${msg}`);
        ctx.run.error = msg;
        if (ctx.run.attempts >= MAX_ERRORS) {
          ctx.run.status = 'failed';
          ctx.run.finished_at = new Date().toISOString();
        }
        await save(ctx);
        break;
      }
      if (next !== stage) {
        log(ctx, `Stage ${stage} → ${next}`);
        ctx.run.attempts = 0;
        ctx.run.error = null;
      }
      ctx.run.stage = next;
      await save(ctx);
    }
  } finally {
    await env.DB.prepare('UPDATE runs SET lease_until = NULL WHERE run_date = ?').bind(date).run();
  }
  return result(ctx.run, ctx.stats);
}

function result(run: RunRow, stats?: Stats): TickResult {
  return { runDate: run.run_date, status: run.status, stage: run.stage, stats: stats ?? parseJSON(run.stats, {}), cost: run.cost_usd, error: run.error };
}

/** Delete a day's run so it can start again from scratch. */
export async function resetRun(env: Env, date: string) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM runs WHERE run_date = ?').bind(date),
    env.DB.prepare('DELETE FROM candidates WHERE run_date = ?').bind(date),
    env.DB.prepare('DELETE FROM items WHERE run_date = ?').bind(date),
    env.DB.prepare('DELETE FROM weekly WHERE week_end = ?').bind(date),
  ]);
}

// ---------------------------------------------------------------- stages

const HANDLERS: Record<Stage, (ctx: Ctx) => Promise<Stage>> = {
  fetch: stageFetch,
  embed: stageEmbed,
  rerank: stageRerank,
  classics: stageClassics,
  summarize: stageSummarize,
  weekly: stageWeekly,
  deliver: stageDeliver,
  done: stageDone,
};

async function stageFetch(ctx: Ctx): Promise<Stage> {
  const { env, s, date } = ctx;
  if (ctx.stats.backfill) return fetchBackfill(ctx);
  const listing = env.MOCK_SOURCES === '1' ? parseArxivRss(FIXTURE_RSS) : await fetchArxivListing(s.categories);
  const prev = await env.DB.prepare(`SELECT stats FROM runs WHERE run_date < ? AND status = 'done' ORDER BY run_date DESC LIMIT 1`).bind(date).first<{ stats: string }>();
  const prevIds = new Set(parseJSON<{ firstIds?: string[] }>(prev?.stats, {}).firstIds ?? []);
  const fresh = listing.filter((c) => !(c.announce_type ?? '').startsWith('replace'));
  const firstIds = fresh.slice(0, 5).map((c) => c.id);
  const unchanged = firstIds.length > 0 && firstIds.every((id) => prevIds.has(id));
  const why = !listing.length ? 'arXiv listing is empty'
    : unchanged ? 'arXiv listing has not changed since the last run'
    : fresh.length < MIN_FRESH ? `arXiv listing looks mid-update (${fresh.length} new of ${listing.length} entries)`
    : null;
  if (why) {
    const lastTry = (ctx.stats.fetchTries ?? 0) + 1 >= MAX_FETCH_TRIES;
    // On the last check, use a thin listing rather than nothing (never an unchanged one).
    if (lastTry && !fresh.length && ctx.s.hfFallback && isWeekday(ctx.date)) return fetchHFFallback(ctx, why);
    if (!(lastTry && fresh.length > 0 && !unchanged)) return waitForListing(ctx, why);
    log(ctx, `${why}; last check, using it anyway.`);
  }
  (ctx.stats as Stats & { firstIds?: string[] }).firstIds = firstIds;

  const arxiv = listing.filter((c) => !(s.skipReplacements && (c.announce_type ?? '').startsWith('replace')));
  const hf = s.includeHF && env.MOCK_SOURCES !== '1' ? await fetchHFDaily([date, addDays(date, -1)]) : [];
  return storeCandidates(ctx, listing.length, arxiv, hf);
}

/** arXiv announces at 20:00 US Eastern the papers submitted in the 24 h before 14:00 Eastern. */
async function fetchBackfill(ctx: Ctx): Promise<Stage> {
  const { s, date } = ctx;
  const to = new Date(`${addDays(date, -1)}T19:00:00Z`);
  const from = new Date(to.getTime() - 24 * 3600_000);
  const listing = await fetchArxivByWindow(s.categories, from, to);
  log(ctx, `Past-day test for ${date}: arXiv API returned ${listing.length} papers submitted ${from.toISOString().slice(0, 16)} to ${to.toISOString().slice(0, 16)} UTC.`);
  const hf = s.includeHF ? await fetchHFDaily([date, addDays(date, -1)]) : [];
  return storeCandidates(ctx, listing.length, listing, hf);
}

function isWeekday(ymd: string): boolean {
  const d = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  return d >= 1 && d <= 5;
}

/** arXiv announced nothing today (holiday or delay): build the edition from Hugging Face's trending papers. */
async function fetchHFFallback(ctx: Ctx, why: string): Promise<Stage> {
  const { env, date } = ctx;
  ctx.stats.fetchTries = (ctx.stats.fetchTries ?? 0) + 1;
  delete ctx.stats.retryAt;
  const hf = env.MOCK_SOURCES === '1' ? [] : await fetchHFDaily([date, addDays(date, -1), addDays(date, -2)]);
  if (!hf.length) {
    log(ctx, `${why}; Hugging Face has no papers either, skipping today.`);
    return skipOrWeekly(ctx);
  }
  ctx.stats.hfFallback = true;
  log(ctx, `${why} after ${ctx.stats.fetchTries} checks; building today's edition from ${hf.length} Hugging Face papers instead.`);
  return storeCandidates(ctx, 0, [], hf, true);
}

async function storeCandidates(ctx: Ctx, listed: number, arxiv: Candidate[], hf: Candidate[], hfOnly = false): Promise<Stage> {
  const { env, s, date } = ctx;
  let all = mergeCandidates(arxiv, hf, s.includeHF || hfOnly);

  // Never feature the same paper twice.
  const featured = new Set<string>();
  for (let i = 0; i < all.length; i += 90) {
    const ids = all.slice(i, i + 90).map((c) => c.id);
    const r = await env.DB.prepare(`SELECT id FROM items WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: string }>();
    for (const x of r.results ?? []) featured.add(x.id);
  }
  const kw = s.excludeKeywords.map((k) => k.toLowerCase()).filter(Boolean);
  all = all.filter((c) => !featured.has(c.id) && !kw.some((k) => `${c.title} ${c.abstract}`.toLowerCase().includes(k)));

  ctx.stats.fetched = listed;
  delete ctx.stats.retryAt;
  ctx.stats.hf = hf.length;
  ctx.stats.candidates = all.length;
  log(ctx, `Fetched ${listed} arXiv + ${hf.length} Hugging Face papers → ${all.length} new candidates.`);
  if (!all.length) return skipOrWeekly(ctx);

  await env.DB.prepare('DELETE FROM candidates WHERE run_date = ?').bind(date).run();
  for (let i = 0; i < all.length; i += 50) {
    await env.DB.batch(all.slice(i, i + 50).map((c: Candidate) => env.DB.prepare(
      `INSERT OR REPLACE INTO candidates (run_date, id, title, abstract, authors, categories, announce_type, hf_upvotes, code_url, thumb_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(date, c.id, c.title, c.abstract, JSON.stringify(c.authors), JSON.stringify(c.categories), c.announce_type ?? null,
      c.hf_upvotes ?? 0, c.code_url ?? null, c.thumb_url ?? null)));
  }
  return 'embed';
}

/** The feed is not updated yet: try again later instead of giving up for the day. */
function waitForListing(ctx: Ctx, why: string): Stage {
  const tries = (ctx.stats.fetchTries ?? 0) + 1;
  ctx.stats.fetchTries = tries;
  if (tries >= MAX_FETCH_TRIES) {
    log(ctx, `${why}; giving up for today after ${tries} checks (arXiv does not publish on weekends or holidays).`);
    return skipOrWeekly(ctx);
  }
  const at = new Date(Date.now() + FETCH_RETRY_MS);
  ctx.stats.retryAt = at.toISOString();
  ctx.run.status = 'pending';
  log(ctx, `${why}; will check again at ${at.toISOString().slice(11, 16)} UTC (check ${tries}/${MAX_FETCH_TRIES}).`);
  return 'fetch';
}

function skipOrWeekly(ctx: Ctx): Stage {
  if (weeklyDue(ctx)) return 'classics';
  ctx.run.status = 'skipped';
  ctx.run.finished_at = new Date().toISOString();
  return 'done';
}

function weeklyDue(ctx: Ctx): boolean {
  return ctx.s.weeklyEnabled && new Date(`${ctx.date}T12:00:00Z`).getUTCDay() === ctx.s.weeklyDay;
}

export async function ensureInterestEmbeddings(env: Env, s: Settings): Promise<void> {
  const r = await env.DB.prepare('SELECT * FROM interests WHERE embedding IS NULL').all<Interest>();
  const rows = r.results ?? [];
  if (!rows.length) return;
  const vecs = await embedTexts(env, s.embedModel, rows.map((i) => `${QUERY_PREFIX}${i.label}${i.kind === 'seed' ? '. ' : ': '}${i.description}`));
  await env.DB.batch(rows.map((i, k) => env.DB.prepare('UPDATE interests SET embedding = ? WHERE id = ?').bind(JSON.stringify(vecs[k]), i.id)));
}

export async function loadProfile(env: Env, s: Settings): Promise<Profile> {
  const interests = await getInterests(env);
  const vec = (i: Interest) => parseJSON<Vec>(i.embedding, []);
  const fb = await env.DB.prepare(
    `SELECT f.signal, i.embedding FROM feedback f JOIN items i ON i.id = f.item_id WHERE i.embedding IS NOT NULL ORDER BY f.created_at DESC LIMIT 300`,
  ).all<{ signal: number; embedding: string }>();
  const liked: Vec[] = [];
  const disliked: Vec[] = [];
  for (const f of fb.results ?? []) {
    const v = parseJSON<Vec>(f.embedding, []);
    if (!v.length) continue;
    (f.signal > 0 ? liked : disliked).push(v);
  }
  const recent = await env.DB.prepare(`SELECT embedding FROM items WHERE embedding IS NOT NULL ORDER BY run_date DESC LIMIT 200`).all<{ embedding: string }>();
  const baseline = centroid((recent.results ?? []).map((r) => parseJSON<Vec>(r.embedding, [])).filter((v) => v.length));
  return {
    topics: interests.filter((i) => i.kind === 'topic' && i.embedding).map((i) => ({ label: i.label, vec: vec(i), weight: i.weight })),
    seeds: interests.filter((i) => i.kind === 'seed' && i.embedding).map((i) => ({ label: i.label, vec: vec(i) })),
    excludes: interests.filter((i) => i.kind === 'exclude' && i.embedding).map((i) => ({ label: i.label, vec: vec(i) })),
    liked: centroid(liked),
    disliked: centroid(disliked),
    baseline,
    feedbackWeight: s.feedbackWeight,
  };
}

export async function profilePrompt(env: Env): Promise<string> {
  const interests = await getInterests(env);
  return profileText(
    interests.filter((i) => i.kind === 'topic').map((i) => ({ label: i.label, description: i.description, weight: i.weight })),
    interests.filter((i) => i.kind === 'seed').map((i) => i.label),
    interests.filter((i) => i.kind === 'exclude').map((i) => i.label + (i.description ? ` (${i.description})` : '')),
  );
}

async function stageEmbed(ctx: Ctx): Promise<Stage> {
  const { env, s, date } = ctx;
  await ensureInterestEmbeddings(env, s);
  const profile = await loadProfile(env, s);
  if (!profile.topics.length && !profile.seeds.length) throw new Error('No interests configured: add at least one topic in the admin page.');
  while (timeLeft(ctx) > 2000) {
    const r = await env.DB.prepare(
      'SELECT id, title, abstract, hf_upvotes FROM candidates WHERE run_date = ? AND embedding IS NULL LIMIT 200',
    ).bind(date).all<{ id: string; title: string; abstract: string; hf_upvotes: number }>();
    const rows = r.results ?? [];
    if (!rows.length) {
      const c = await env.DB.prepare('SELECT COUNT(*) AS n FROM candidates WHERE run_date = ?').bind(date).first<{ n: number }>();
      ctx.stats.embedded = c?.n ?? 0;
      return 'rerank';
    }
    const vecs = await embedTexts(env, s.embedModel, rows.map((x) => paperText(x.title, x.abstract)));
    await env.DB.batch(rows.map((x, k) => {
      const sc = scorePaper(vecs[k], profile, x.hf_upvotes);
      return env.DB.prepare('UPDATE candidates SET embedding = ?, sim = ?, topic = ? WHERE run_date = ? AND id = ?')
        .bind(JSON.stringify(vecs[k]), sc.sim, sc.topic, date, x.id);
    }));
  }
  return 'embed';
}

interface PoolRow {
  id: string; title: string; abstract: string; authors: string; categories: string;
  hf_upvotes: number; code_url: string | null; thumb_url: string | null; embedding: string; sim: number; topic: string | null;
}

async function stageRerank(ctx: Ctx): Promise<Stage> {
  const { env, s, date } = ctx;
  const r = await env.DB.prepare(
    `SELECT id, title, abstract, authors, categories, hf_upvotes, code_url, thumb_url, embedding, sim, topic
     FROM candidates WHERE run_date = ? AND sim IS NOT NULL ORDER BY sim DESC LIMIT ?`,
  ).bind(date, s.rerankPool).all<PoolRow>();
  const poolRows = r.results ?? [];
  if (!poolRows.length) return skipOrWeekly(ctx);

  const llmScores = new Map<string, { score: number; reason: string }>();
  try {
    const papers = poolRows.map((p) => ({ id: p.id, title: p.title, abstract: p.abstract }));
    const { data, usage } = await chatJSON<{ scores?: { id: string; score: number; reason?: string }[] }>(env, s, {
      system: rerankSystem(await getProfileText(ctx)),
      user: rerankUser(papers),
      maxTokens: 4000,
      mock: () => mockRerank(papers),
    });
    addUsage(ctx, usage);
    for (const x of data.scores ?? []) {
      const id = String(x.id).replace(/v\d+$/, '').replace(/^arXiv:/i, '');
      if (Number.isFinite(Number(x.score))) llmScores.set(id, { score: Math.min(10, Math.max(0, Number(x.score))), reason: x.reason ?? '' });
    }
  } catch (e) {
    ctx.stats.rerankFallback = true;
    log(ctx, `Re-ranking failed, using embedding similarity only: ${(e as Error).message}`);
  }

  const blended = blendScores(poolRows.map((p) => ({ id: p.id, sim: p.sim, llm: llmScores.get(p.id)?.score ?? 5 })));
  const chosen = mmrSelect(
    poolRows.map((p) => ({ ...p, score: blended.get(p.id) ?? 0, vec: parseJSON<Vec>(p.embedding, []) })),
    s.dailyCount,
    s.diversity,
  );

  await env.DB.prepare(`DELETE FROM items WHERE run_date = ? AND kind = 'daily'`).bind(date).run();
  await env.DB.batch(chosen.map((p, i) => env.DB.prepare(
    `INSERT OR REPLACE INTO items (id, run_date, rank, status, deep, title, abstract, authors, categories, hf_upvotes, code_url, thumb_url,
       score_sim, score_llm, score, topic, reason, embedding, prompt_version)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(p.id, date, i + 1, i < s.deepReadCount ? 1 : 0, p.title, p.abstract, p.authors, p.categories, p.hf_upvotes, p.code_url, p.thumb_url,
    p.sim, llmScores.get(p.id)?.score ?? 0, p.score, p.topic, llmScores.get(p.id)?.reason ?? null, p.embedding, PROMPT_VERSION)));
  ctx.stats.selected = chosen.length;
  log(ctx, `Selected ${chosen.length} papers from a pool of ${poolRows.length}.`);
  return 'classics';
}

/**
 * Weekly "worth revisiting" slot: older, well-cited arXiv papers that match the
 * interests and were never featured. Runs on the weekly day; failures never block the edition.
 */
async function stageClassics(ctx: Ctx): Promise<Stage> {
  const { env, s, date } = ctx;
  if (!weeklyDue(ctx) || !s.classicsEnabled || s.classicsCount <= 0 || ctx.stats.classics !== undefined) return 'summarize';
  ctx.stats.classics = 0;
  try {
    const interests = await getInterests(env);
    const topics = interests.filter((i) => i.kind === 'topic').sort((a, b) => b.weight - a.weight).slice(0, 8);
    const toYear = Number(date.slice(0, 4)) - 1;
    const pool = new Map<string, ClassicCandidate>();
    for (const t of topics) {
      const query = `${t.label} ${t.description.split(/[,.:;]/)[0]}`.slice(0, 160);
      try {
        for (const c of await searchClassics(query, { fromYear: s.classicsFromYear, toYear, minCitations: s.classicsMinCitations, apiKey: env.OPENALEX_API_KEY })) {
          if (!pool.has(c.id)) pool.set(c.id, c);
        }
      } catch (e) {
        log(ctx, `Older papers search for "${t.label}" failed: ${(e as Error).message}`);
        if (/daily budget/.test((e as Error).message)) break;
      }
    }
    let cands = [...pool.values()];
    if (cands.length) {
      const featured = new Set<string>();
      for (let i = 0; i < cands.length; i += 90) {
        const ids = cands.slice(i, i + 90).map((c) => c.id);
        const r = await env.DB.prepare(`SELECT id FROM items WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: string }>();
        for (const x of r.results ?? []) featured.add(x.id);
      }
      cands = cands.filter((c) => !featured.has(c.id));
    }
    if (!cands.length) {
      log(ctx, 'No older papers found this week.');
      return 'summarize';
    }
    await ensureInterestEmbeddings(env, s);
    const profile = await loadProfile(env, s);
    const vecs = await embedTexts(env, s.embedModel, cands.map((c) => paperText(c.title, c.abstract)));
    const scored = cands.map((c, k) => {
      const sc = scorePaper(vecs[k], profile);
      // Relevance first; citations only break ties between similarly relevant papers.
      return { ...c, vec: vecs[k], topic: sc.topic, sim: sc.sim, score: sc.sim + 0.02 * Math.log10(1 + c.citations) };
    });
    const chosen = mmrSelect(scored, s.classicsCount, s.diversity);
    await env.DB.batch(chosen.map((c, i) => env.DB.prepare(
      `INSERT OR REPLACE INTO items (id, run_date, rank, status, deep, title, abstract, authors, categories, hf_upvotes, score_sim, score_llm, score,
         topic, reason, embedding, prompt_version, kind, year, citations)
       VALUES (?, ?, ?, 'pending', 0, ?, ?, ?, '[]', 0, ?, 0, ?, ?, ?, ?, ?, 'classic', ?, ?)`,
    ).bind(c.id, date, 100 + i + 1, c.title, c.abstract, JSON.stringify(c.authors), c.sim, Math.min(1, c.sim), c.topic,
      `A well-cited ${c.year} paper (${c.citations.toLocaleString('en')} citations) that matches your interest in ${c.topic ?? 'your topics'}.`,
      JSON.stringify(c.vec), PROMPT_VERSION, c.year, c.citations)));
    ctx.stats.classics = chosen.length;
    log(ctx, `Added ${chosen.length} older papers worth revisiting (from ${cands.length} candidates).`);
  } catch (e) {
    log(ctx, `Older papers slot skipped: ${(e as Error).message}`);
  }
  return 'summarize';
}

async function getProfileText(ctx: Ctx): Promise<string> {
  if (!ctx.profile) ctx.profile = await profilePrompt(ctx.env);
  return ctx.profile;
}

interface PendingRow {
  id: string; title: string; abstract: string; authors: string; deep: number; attempts: number; thumb_url: string | null; reason: string | null;
}

async function stageSummarize(ctx: Ctx): Promise<Stage> {
  const { env, s, date } = ctx;
  while (timeLeft(ctx) > 5000) {
    const r = await env.DB.prepare(
      `SELECT id, title, abstract, authors, deep, attempts, thumb_url, reason FROM items WHERE run_date = ? AND status = 'pending' ORDER BY rank LIMIT 3`,
    ).bind(date).all<PendingRow>();
    const rows = r.results ?? [];
    if (!rows.length) {
      const c = await env.DB.prepare(`SELECT status, COUNT(*) AS n FROM items WHERE run_date = ? GROUP BY status`).bind(date).all<{ status: string; n: number }>();
      for (const x of c.results ?? []) {
        if (x.status === 'ready') ctx.stats.summarized = x.n;
        if (x.status === 'failed') ctx.stats.failedSummaries = x.n;
      }
      return 'weekly';
    }
    if (ctx.run.cost_usd >= s.maxCostPerDay) {
      log(ctx, `Daily cost cap ($${s.maxCostPerDay}) reached; remaining papers keep their abstract only.`);
      await env.DB.prepare(`UPDATE items SET status = 'failed' WHERE run_date = ? AND status = 'pending'`).bind(date).run();
      continue;
    }
    const system = summarySystem(await getProfileText(ctx), s.persianMode === 'always');
    const usages = await pool(rows, 3, (row) => summarizeOne(ctx, row, system));
    for (const u of usages) if (u) addUsage(ctx, u);
    await save(ctx);
  }
  return 'summarize';
}

async function summarizeOne(ctx: Ctx, row: PendingRow, system: string): Promise<Usage | null> {
  const { env, s } = ctx;
  try {
    let full: Awaited<ReturnType<typeof fetchArxivFullText>> = null;
    try { if (env.MOCK_SOURCES !== '1') full = await fetchArxivFullText(row.id, row.deep ? s.deepChars : 0); } catch { /* HTML render is optional */ }
    const authors = parseJSON<string[]>(row.authors, []);
    const { data, usage } = await chatJSON<unknown>(env, s, {
      system,
      user: summaryUser({ id: row.id, title: row.title, authors, abstract: row.abstract, reason: row.reason, fullText: row.deep ? full?.text : null }),
      maxTokens: 3500,
      mock: () => (s.persianMode === 'always' ? mockSummary(row.title) : { ...mockSummary(row.title), fa: undefined }),
    });
    const summary = normalizeSummary(data, s.persianMode === 'always');
    await env.DB.prepare(`UPDATE items SET status = 'ready', summary = ?, thumb_url = ?, model = ? WHERE id = ?`)
      .bind(JSON.stringify(summary), row.thumb_url ?? full?.figure ?? null, s.model, row.id).run();
    return usage;
  } catch (e) {
    const attempts = row.attempts + 1;
    log(ctx, `Summary for ${row.id} failed (attempt ${attempts}/3): ${(e as Error).message}`);
    await env.DB.prepare(`UPDATE items SET attempts = ?, status = ? WHERE id = ?`).bind(attempts, attempts >= 3 ? 'failed' : 'pending', row.id).run();
    return null;
  }
}

async function stageWeekly(ctx: Ctx): Promise<Stage> {
  const { env, s, date } = ctx;
  if (!weeklyDue(ctx)) return 'deliver';
  const exists = await env.DB.prepare('SELECT 1 FROM weekly WHERE week_end = ?').bind(date).first();
  if (exists) return 'deliver';
  const r = await env.DB.prepare(
    `SELECT id, title, summary, topic FROM items WHERE status = 'ready' AND kind = 'daily' AND run_date > ? AND run_date <= ? ORDER BY score DESC LIMIT 40`,
  ).bind(addDays(date, -7), date).all<{ id: string; title: string; summary: string; topic: string | null }>();
  const rows = (r.results ?? []).map((x) => {
    const sm = parseJSON<{ en?: { tldr?: string }; tags?: string[] }>(x.summary, {});
    return { id: x.id, title: x.title, tldr: sm.en?.tldr ?? '', tags: [...(sm.tags ?? []), ...(x.topic ? [x.topic] : [])] };
  });
  if (rows.length < 3) {
    log(ctx, 'Not enough papers this week for a weekly briefing.');
    return 'deliver';
  }
  try {
    const { data, usage } = await chatJSON<WeeklyContent>(env, s, {
      system: weeklySystem(await getProfileText(ctx), s.persianMode === 'always'),
      user: weeklyUser(rows),
      maxTokens: 3000,
      mock: () => (s.persianMode === 'always' ? mockWeekly(rows.map((x) => x.id)) : { en: mockWeekly(rows.map((x) => x.id)).en }),
    });
    addUsage(ctx, usage);
    if (!data?.en?.body || (s.persianMode === 'always' && !data?.fa?.body)) throw new Error('Weekly briefing is incomplete');
    await env.DB.prepare('INSERT OR REPLACE INTO weekly (week_end, content) VALUES (?, ?)').bind(date, JSON.stringify(data)).run();
    ctx.stats.weekly = true;
    log(ctx, 'Weekly briefing written.');
  } catch (e) {
    log(ctx, `Weekly briefing failed: ${(e as Error).message}`);
  }
  return 'deliver';
}

export const HF_NOTE = "arXiv published no new papers today, so this edition comes from Hugging Face's trending papers.";

async function stageDeliver(ctx: Ctx): Promise<Stage> {
  const { env, date } = ctx;
  const items = (await itemsForDate(env, date)).filter((i) => i.status === 'ready' || i.status === 'failed');
  const weeklyRow = await env.DB.prepare('SELECT content FROM weekly WHERE week_end = ?').bind(date).first<{ content: string }>();
  const weekly = weeklyRow ? parseJSON<WeeklyContent | null>(weeklyRow.content, null) : null;
  const d = (ctx.stats.delivery ??= {});
  if (!items.length && !weekly) return 'done';
  const s = ctx.stats.hfFallback ? { ...ctx.s, editionNote: HF_NOTE } : ctx.s;

  const channels: [string, boolean, () => Promise<void>][] = [
    ['email', s.emailEnabled, () => sendEmailDigest(env, s, date, items, weekly)],
    ['telegram', s.telegramEnabled, () => sendTelegramDigest(env, s, date, items, weekly)],
    ['channel', s.telegramChannelEnabled, async () => {
      let articleUrl: string | null = null;
      if (s.telegramArticle) {
        try {
          ctx.stats.telegraph = await publishArticle(env, s, date, items, weekly, ctx.stats.telegraph, ctx.stats.fetched);
          articleUrl = ctx.stats.telegraph.url;
          log(ctx, `Telegraph article: ${articleUrl}`);
        } catch (e) {
          log(ctx, `Telegraph article failed, posting without it: ${(e as Error).message}`);
        }
      }
      await sendTelegramChannel(env, s, date, items, weekly, articleUrl);
    }],
  ];
  let waiting = false;
  for (const [name, enabled, send] of channels) {
    const st = (d[name] ??= { status: enabled ? 'failed' : 'skipped', tries: 0 });
    if (!enabled) { st.status = 'skipped'; continue; }
    if (st.status === 'sent' || st.tries >= 3) continue;
    try {
      await send();
      st.status = 'sent';
      st.error = undefined;
      log(ctx, `Delivered by ${name}.`);
    } catch (e) {
      st.tries += 1;
      st.status = 'failed';
      st.error = (e as Error).message;
      log(ctx, `Delivery by ${name} failed (try ${st.tries}/3): ${st.error}`);
      if (st.tries < 3) waiting = true;
    }
  }
  if (waiting) { ctx.stop = true; return 'deliver'; }
  return 'done';
}

async function stageDone(ctx: Ctx): Promise<Stage> {
  const { env, date } = ctx;
  if (ctx.run.status === 'running') {
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM items WHERE run_date = ?`).bind(date).first<{ n: number }>();
    ctx.run.status = (n?.n ?? 0) > 0 || ctx.stats.weekly ? 'done' : 'skipped';
    ctx.run.finished_at = new Date().toISOString();
  }
  // Keep only the latest few days of raw candidates (and their embeddings).
  await env.DB.prepare('DELETE FROM candidates WHERE run_date < ?').bind(addDays(date, -2)).run();
  await bumpCache(env);
  log(ctx, `Run finished: ${ctx.run.status}. Cost $${ctx.run.cost_usd.toFixed(4)}.`);
  return 'done';
}
