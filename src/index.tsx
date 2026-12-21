import { Hono, type Context } from 'hono';
import type { Env, Interest } from './types';
import { getSettings, saveSettings, coerceSettings, bumpCache } from './settings';
import {
  adjacentDates, archiveDays, ensureInterests, feedbackMap, getInterests, getItem, getRun,
  itemsForDate, latestDate, latestWeekly, recentRuns, searchItems,
} from './db';
import { authConfigured, checkPassword, endSession, isAdmin, requireAdmin, startSession } from './auth';
import { tick, resetRun, ensureInterestEmbeddings, loadProfile } from './pipeline';
import { scorePaper, type Vec } from './rank';
import { lookupArxiv } from './sources/arxiv';
import { buildRss } from './rss';
import { sendEmailDigest } from './deliver/email';
import { sendTelegramChannel, sendTelegramDigest } from './deliver/telegram';
import { publishArticle, type Article } from './deliver/telegraph';
import type { WeeklyContent } from './prompts';
import { isArxivId, isYmd, localParts, parseJSON, sleep } from './util';
import { ASSETS } from './assets.generated';
import { ArchivePage, FeedPage, NotFound, PaperCard, PaperPage, SearchPage, WeeklyBanner, WeeklyPage } from './views/public';
import { persianForItem, persianForWeekly, PersianError } from './persian';
import { Dashboard, InterestsPage, LoginPage, PreviewPage, SettingsPage } from './views/admin';

type C = Context<{ Bindings: Env }>;
const app = new Hono<{ Bindings: Env }>();

async function page(c: C, el: unknown, status = 200) {
  const body = await (el as { toString(): string | Promise<string> }).toString();
  return c.html(`<!DOCTYPE html>${body}`, status as 200);
}

/** An HTML fragment (no doctype), for swapping one card in place. */
async function fragment(c: C, el: unknown) {
  return c.html(await (el as { toString(): string | Promise<string> }).toString());
}

// ------------------------------------------------------------ static files
// Bundled into the Worker (see scripts/build-assets.mjs). URLs carry ?v=N, so cache long.
app.use('*', async (c, next) => {
  const a = c.req.method === 'GET' ? ASSETS[c.req.path] : undefined;
  if (!a) return next();
  const etag = `"${a.etag}"`;
  const headers = {
    'Content-Type': a.type,
    ETag: etag,
    'Cache-Control': c.req.path === '/sw.js' ? 'no-cache' : 'public, max-age=86400, stale-while-revalidate=604800',
  };
  if (c.req.header('If-None-Match') === etag) return new Response(null, { status: 304, headers });
  return new Response(a.body, { headers });
});

// ------------------------------------------------------------ edge cache
// Public pages are cached at the edge under a version key; each finished run
// bumps the version, so readers never see stale editions and the DB is rarely hit.
app.use('*', async (c, next) => {
  const path = c.req.path;
  if (c.req.method !== 'GET' || path.startsWith('/admin') || path.startsWith('/fig/')) return next();
  if (await isAdmin(c)) {
    await next();
    c.res.headers.set('Cache-Control', 'private, no-store');
    return;
  }
  const s = await getSettings(c.env);
  const url = new URL(c.req.url);
  url.searchParams.set('__v', String(s.cacheVersion));
  const key = new Request(url.toString());
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(key);
  if (hit) return hit;
  await next();
  if (c.res.status === 200) {
    const res = new Response(c.res.clone().body, c.res);
    res.headers.set('Cache-Control', 'public, max-age=300, s-maxage=86400');
    c.executionCtx.waitUntil(cache.put(key, res));
    c.res.headers.set('Cache-Control', 'public, max-age=300');
  }
});

// ------------------------------------------------------------ public pages

async function feedFor(c: C, date: string | null, home: boolean) {
  const s = await getSettings(c.env);
  const admin = await isAdmin(c);
  await ensureInterests(c.env);
  const [items, interests, run, nav, w] = await Promise.all([
    date ? itemsForDate(c.env, date) : Promise.resolve([]),
    getInterests(c.env),
    date ? getRun(c.env, date) : Promise.resolve(null),
    date ? adjacentDates(c.env, date) : Promise.resolve({ prev: null, next: null }),
    latestWeekly(c.env, date ?? undefined),
  ]);
  if (date && !items.length && !home) return page(c, <NotFound s={s} />, 404);
  const fb = admin ? await feedbackMap(c.env, items.map((i) => i.id)) : new Map<string, number>();
  const weekly = w && date && w.week_end > addDaysStr(date, -7)
    ? { date: w.week_end, content: parseJSON<WeeklyContent>(w.content, null as unknown as WeeklyContent) } : null;
  return page(c, <FeedPage s={s} date={date} items={items} admin={admin} fb={fb} stats={run ? parseJSON(run.stats, {}) : null}
    interests={interests} weekly={weekly && weekly.content ? weekly : null} nav={nav} home={home} />);
}

function addDaysStr(d: string, n: number) {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

app.get('/', async (c) => feedFor(c, await latestDate(c.env), true));

app.get('/day/:date', async (c) => {
  const date = c.req.param('date');
  if (!isYmd(date)) return c.notFound();
  return feedFor(c, date, false);
});

app.get('/paper/:id{.+}', async (c) => {
  const id = c.req.param('id');
  if (!isArxivId(id)) return c.notFound();
  const s = await getSettings(c.env);
  const it = await getItem(c.env, id);
  if (!it || it.status === 'pending') return c.notFound();
  const admin = await isAdmin(c);
  const siblings = (await itemsForDate(c.env, it.run_date)).filter((x) => x.id !== id).slice(0, 6);
  const fb = admin ? (await feedbackMap(c.env, [id])).get(id) : undefined;
  return page(c, <PaperPage s={s} it={it} admin={admin} fb={fb} siblings={siblings} />);
});

app.get('/archive', async (c) => {
  const s = await getSettings(c.env);
  return page(c, <ArchivePage s={s} days={await archiveDays(c.env)} admin={await isAdmin(c)} />);
});

async function weeklyPage(c: C, date?: string) {
  const s = await getSettings(c.env);
  const row = date
    ? await c.env.DB.prepare('SELECT * FROM weekly WHERE week_end = ?').bind(date).first<{ week_end: string; content: string }>()
    : await latestWeekly(c.env);
  if (date && !row) return c.notFound();
  const list = (await c.env.DB.prepare('SELECT week_end FROM weekly ORDER BY week_end DESC LIMIT 52').all<{ week_end: string }>()).results?.map((r) => r.week_end) ?? [];
  const w = row ? { date: row.week_end, content: parseJSON<WeeklyContent>(row.content, null as unknown as WeeklyContent) } : null;
  return page(c, <WeeklyPage s={s} w={w && w.content ? w : null} list={list} admin={await isAdmin(c)} />);
}
app.get('/weekly', (c) => weeklyPage(c));
app.get('/weekly/:date', (c) => (isYmd(c.req.param('date')) ? weeklyPage(c, c.req.param('date')) : c.notFound()));

app.get('/search', async (c) => {
  const s = await getSettings(c.env);
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const items = q.length >= 2 ? await searchItems(c.env, q) : [];
  return page(c, <SearchPage s={s} q={q} items={items} admin={await isAdmin(c)} />);
});

async function recentItems(c: C, days = 14) {
  const r = await c.env.DB.prepare(`SELECT DISTINCT run_date FROM items WHERE status != 'pending' ORDER BY run_date DESC LIMIT ?`).bind(days).all<{ run_date: string }>();
  const out = [];
  for (const d of r.results ?? []) out.push(...(await itemsForDate(c.env, d.run_date)));
  return out;
}

app.get('/rss.xml', async (c) => {
  const s = await getSettings(c.env);
  return c.body(buildRss(s, await recentItems(c, 7), 'en'), 200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
});
app.get('/rss-fa.xml', async (c) => {
  const s = await getSettings(c.env);
  return c.body(buildRss(s, await recentItems(c, 7), 'fa'), 200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
});

app.get('/api/latest.json', async (c) => {
  const s = await getSettings(c.env);
  const date = await latestDate(c.env);
  const items = date ? await itemsForDate(c.env, date) : [];
  const base = s.siteUrl.replace(/\/$/, '');
  return c.json({
    date,
    items: items.map((i) => ({
      id: i.id, rank: i.rank, title: i.title, authors: i.authors, topic: i.topic, score: Math.round(i.score * 1000) / 1000,
      url: `${base}/paper/${i.id}`, arxiv: `https://arxiv.org/abs/${i.id}`, code: i.code_url,
      summary: i.summary,
    })),
  }, 200, { 'Access-Control-Allow-Origin': '*' });
});

app.get('/sitemap.xml', async (c) => {
  const s = await getSettings(c.env);
  const base = s.siteUrl.replace(/\/$/, '');
  const days = await archiveDays(c.env, 400);
  const ids = (await c.env.DB.prepare(`SELECT id, run_date FROM items WHERE status != 'pending' ORDER BY run_date DESC LIMIT 2000`).all<{ id: string; run_date: string }>()).results ?? [];
  const urls = [`${base}/`, `${base}/archive`, `${base}/weekly`, ...days.map((d) => `${base}/day/${d.run_date}`), ...ids.map((i) => `${base}/paper/${i.id}`)];
  return c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`,
    200, { 'Content-Type': 'application/xml' });
});

/** Figure thumbnails, proxied and cached for a month (kinder to arXiv, faster for readers). */
app.get('/fig/:id{.+}', async (c) => {
  const id = c.req.param('id');
  if (!isArxivId(id)) return c.notFound();
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(c.req.url);
  if (hit) return hit;
  const row = await c.env.DB.prepare('SELECT thumb_url FROM items WHERE id = ?').bind(id).first<{ thumb_url: string | null }>();
  if (!row?.thumb_url || !/^https:\/\//.test(row.thumb_url)) return c.notFound();
  const res = await fetch(row.thumb_url, { headers: { 'User-Agent': 'feed.aminghuf.com' } });
  const type = res.headers.get('Content-Type') ?? '';
  if (!res.ok || !type.startsWith('image/')) return c.notFound();
  const out = new Response(res.body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=2592000, immutable' } });
  c.executionCtx.waitUntil(cache.put(c.req.url, out.clone()));
  return out;
});

// ------------------------------------------------------------ on-demand Persian
// Public (the button is on every card), but same-origin only, capped per day, and
// each paper is translated once; the response is the re-rendered card.

function sameOrigin(c: C): boolean {
  const origin = c.req.header('Origin');
  return Boolean(origin) && new URL(origin!).host === new URL(c.req.url).host;
}

function persianFail(c: C, e: unknown) {
  if (e instanceof PersianError) return c.json({ error: e.message }, e.status);
  console.error(e);
  return c.json({ error: 'Something went wrong' }, 500);
}

app.post('/api/fa/paper/:id{.+}', async (c) => {
  const id = c.req.param('id');
  if (!isArxivId(id) || !sameOrigin(c)) return c.json({ error: 'Bad request' }, 400);
  try {
    const s = await getSettings(c.env, true);
    await persianForItem(c.env, s, id);
    const it = await getItem(c.env, id);
    const admin = await isAdmin(c);
    const fb = admin ? (await feedbackMap(c.env, [id])).get(id) : undefined;
    const dayItems = it?.kind === 'classic' ? (await itemsForDate(c.env, it.run_date)).filter((x) => x.kind === 'classic') : [];
    const num = it?.kind === 'classic' ? dayItems.findIndex((x) => x.id === id) + 1 : undefined;
    return fragment(c, <PaperCard it={it!} admin={admin} fb={fb} num={num} />);
  } catch (e) {
    return persianFail(c, e);
  }
});

app.post('/api/fa/weekly/:date', async (c) => {
  const date = c.req.param('date');
  if (!isYmd(date) || !sameOrigin(c)) return c.json({ error: 'Bad request' }, 400);
  try {
    const s = await getSettings(c.env, true);
    const w = await persianForWeekly(c.env, s, date);
    return fragment(c, <WeeklyBanner w={w} date={date} compact={c.req.query('compact') === '1'} />);
  } catch (e) {
    return persianFail(c, e);
  }
});

// ------------------------------------------------------------ admin

app.get('/admin/login', async (c) => {
  if (await isAdmin(c)) return c.redirect('/admin');
  return page(c, <LoginPage s={await getSettings(c.env)} configured={authConfigured(c.env)} />);
});

app.post('/admin/login', async (c) => {
  const form = await c.req.parseBody();
  const ok = await checkPassword(c.env, String(form.password ?? ''));
  if (!ok) {
    await sleep(800);
    return page(c, <LoginPage s={await getSettings(c.env)} configured={authConfigured(c.env)} error="Wrong password." />, 401);
  }
  await startSession(c);
  return c.redirect('/admin');
});

app.post('/admin/logout', async (c) => {
  endSession(c);
  return c.redirect('/');
});

app.use('/admin', requireAdmin);
app.use('/admin/*', async (c, next) => {
  if (c.req.path === '/admin/login') return next();
  return requireAdmin(c, next);
});

app.get('/admin', async (c) => {
  const s = await getSettings(c.env, true);
  const today = localParts(new Date(), s.timezone).date;
  const interests = await getInterests(c.env);
  const checks: [string, boolean, string][] = [
    ['DeepSeek API key', Boolean(c.env.DEEPSEEK_API_KEY), 'run: npx wrangler secret put DEEPSEEK_API_KEY'],
    ['Admin login', authConfigured(c.env), 'set ADMIN_PASSWORD and SESSION_SECRET (16+ characters)'],
    ['Email binding', Boolean(c.env.EMAIL) || !s.emailEnabled, 'add send_email to wrangler.jsonc and onboard the domain to Email Sending'],
    ['Telegram bot token', Boolean(c.env.TELEGRAM_BOT_TOKEN) || !s.telegramEnabled, 'run: npx wrangler secret put TELEGRAM_BOT_TOKEN'],
    ['Telegram chat ID', Boolean(s.telegramChatId) || !s.telegramEnabled, 'set it in Settings → Delivery'],
    ['Telegram channel ID', Boolean(s.telegramChannelId) || !s.telegramChannelEnabled, 'set it in Settings → Delivery'],
    ['Telegram bot token (channel)', Boolean(c.env.TELEGRAM_BOT_TOKEN) || !s.telegramChannelEnabled, 'run: npx wrangler secret put TELEGRAM_BOT_TOKEN'],
    ['Interests', interests.some((i) => i.kind === 'topic' || i.kind === 'seed'), 'add at least one topic'],
    ['OpenAlex key (older papers)', Boolean(c.env.OPENALEX_API_KEY) || !s.classicsEnabled, 'optional: without a free key, the weekly older-papers search shares a small keyless budget'],
  ];
  return page(c, <Dashboard s={s} runs={await recentRuns(c.env, 21)} today={today} checks={checks} />);
});

app.post('/admin/api/run', async (c) => {
  const s = await getSettings(c.env, true);
  const body = await c.req.json<{ mode?: string; date?: string }>().catch(() => ({} as { mode?: string; date?: string }));
  const today = localParts(new Date(), s.timezone).date;
  const date = body.date && isYmd(body.date) && body.date <= today ? body.date : today;
  if (body.mode === 'backfill') {
    // Build an edition for a past day from the arXiv API (the RSS feed only shows the latest day).
    if (date >= today) return c.json({ error: 'Pick a day before today' }, 400);
    await resetRun(c.env, date);
    await c.env.DB.prepare(`INSERT INTO runs (run_date, status, stage, stats, started_at) VALUES (?, 'running', 'fetch', '{"backfill":true}', datetime('now'))`).bind(date).run();
  }
  const existing = await getRun(c.env, date);
  // "Run now" on a day that was skipped or failed starts it over; a finished day needs an explicit reset.
  if (body.mode === 'reset' || (body.mode === 'start' && existing && ['skipped', 'failed'].includes(existing.status))) await resetRun(c.env, date);
  // Only an explicit click skips the "check arXiv again later" wait; the page's follow-up polls respect it.
  const r = await tick(c.env, { budgetMs: 20_000, force: true, skipWait: body.mode !== 'continue', date });
  const run = await getRun(c.env, date);
  return c.json({ ...r, log: parseJSON<{ t: string; m: string }[]>(run?.log, []).slice(-30) });
});

app.post('/admin/api/feedback', async (c) => {
  const { id, signal } = await c.req.json<{ id: string; signal: number }>();
  if (!isArxivId(id) || ![1, -1, 2].includes(signal)) return c.json({ error: 'bad request' }, 400);
  const cur = await c.env.DB.prepare('SELECT signal FROM feedback WHERE item_id = ?').bind(id).first<{ signal: number }>();
  if (cur?.signal === signal) {
    await c.env.DB.prepare('DELETE FROM feedback WHERE item_id = ?').bind(id).run();
    return c.json({ signal: 0 });
  }
  await c.env.DB.prepare(`INSERT INTO feedback (item_id, signal) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET signal = excluded.signal, created_at = datetime('now')`).bind(id, signal).run();
  return c.json({ signal });
});

app.post('/admin/api/test/:channel', async (c) => {
  const s = await getSettings(c.env, true);
  const date = (await latestDate(c.env)) ?? localParts(new Date(), s.timezone).date;
  const all = await itemsForDate(c.env, date);
  const items = all.slice(0, 3);
  try {
    const ch = c.req.param('channel');
    if (ch === 'article' || ch === 'channel') {
      // Create or update the day's Telegraph article and remember it on the run, so later posts reuse it.
      const run = await getRun(c.env, date);
      const st = parseJSON<{ telegraph?: Article; fetched?: number }>(run?.stats, {});
      const weeklyRow = await c.env.DB.prepare('SELECT content FROM weekly WHERE week_end = ?').bind(date).first<{ content: string }>();
      const weekly = weeklyRow ? parseJSON<WeeklyContent | null>(weeklyRow.content, null) : null;
      const art = s.telegramArticle || ch === 'article' ? await publishArticle(c.env, s, date, all, weekly, st.telegraph, st.fetched) : null;
      if (art && run) await c.env.DB.prepare(`UPDATE runs SET stats = json_set(stats, '$.telegraph', json(?)) WHERE run_date = ?`).bind(JSON.stringify(art), date).run();
      if (ch === 'article') return c.json({ ok: true, message: `Article for ${date}: ${art!.url}` });
      await sendTelegramChannel(c.env, s, date, all, weekly, art?.url);
      return c.json({ ok: true, message: `Posted ${all.length} papers from ${date} to ${s.telegramChannelId}${art ? ` with ${art.url}` : ''}.` });
    }
    if (ch === 'email') await sendEmailDigest(c.env, { ...s, siteTitle: `[Test] ${s.siteTitle}` }, date, items, null);
    else if (ch === 'telegram') await sendTelegramDigest(c.env, { ...s, siteTitle: `[Test] ${s.siteTitle}` }, date, items, null);
    else return c.json({ ok: false, message: `Unknown channel: ${ch}` }, 400);
    return c.json({ ok: true, message: `Sent (${items.length} papers from ${date}).` });
  } catch (e) {
    return c.json({ ok: false, message: (e as Error).message }, 500);
  }
});

app.get('/admin/interests', async (c) => {
  const s = await getSettings(c.env);
  await ensureInterests(c.env);
  return page(c, <InterestsPage s={s} interests={await getInterests(c.env)} flash={c.req.query('ok') ? 'Saved.' : c.req.query('err') ?? undefined} />);
});

app.post('/admin/interests', async (c) => {
  const f = await c.req.parseBody();
  const kind = String(f.kind ?? '') as Interest['kind'];
  if (!['topic', 'seed', 'exclude'].includes(kind)) return c.redirect('/admin/interests?err=Unknown+kind');
  if (kind === 'seed') {
    const ids = [...new Set([...String(f.arxiv ?? '').matchAll(/(\d{4}\.\d{4,5})/g)].map((m) => m[1]))].slice(0, 10);
    if (!ids.length) return c.redirect('/admin/interests?err=No+arXiv+IDs+found');
    let papers;
    try { papers = await lookupArxiv(ids); } catch (e) { return c.redirect(`/admin/interests?err=${encodeURIComponent((e as Error).message)}`); }
    if (!papers.length) return c.redirect('/admin/interests?err=Papers+not+found+on+arXiv');
    await c.env.DB.batch(papers.map((p) => c.env.DB.prepare('INSERT INTO interests (kind, label, description, weight) VALUES (?, ?, ?, 1)')
      .bind('seed', p.title.slice(0, 200), p.abstract.slice(0, 1500))));
  } else {
    const label = String(f.label ?? '').trim().slice(0, 120);
    if (!label) return c.redirect('/admin/interests?err=Label+is+required');
    await c.env.DB.prepare('INSERT INTO interests (kind, label, description, weight) VALUES (?, ?, ?, ?)')
      .bind(kind, label, String(f.description ?? '').trim().slice(0, 1000), clampW(Number(f.weight ?? 1))).run();
  }
  await bumpCache(c.env);
  return c.redirect('/admin/interests?ok=1');
});

const clampW = (w: number) => (Number.isFinite(w) ? Math.min(2, Math.max(0, w)) : 1);

app.post('/admin/interests/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const f = await c.req.parseBody();
  if (f.action === 'delete') {
    await c.env.DB.prepare('DELETE FROM interests WHERE id = ?').bind(id).run();
  } else {
    await c.env.DB.prepare(`UPDATE interests SET label = ?, description = ?, weight = ?, embedding = NULL, updated_at = datetime('now') WHERE id = ?`)
      .bind(String(f.label ?? '').trim().slice(0, 200), String(f.description ?? '').trim().slice(0, 1500), clampW(Number(f.weight ?? 1)), id).run();
  }
  await bumpCache(c.env);
  return c.redirect('/admin/interests?ok=1');
});

app.get('/admin/settings', async (c) => {
  return page(c, <SettingsPage s={await getSettings(c.env, true)} flash={c.req.query('ok') ? 'Settings saved.' : undefined} />);
});

app.post('/admin/settings', async (c) => {
  const form = (await c.req.parseBody({ all: true })) as Record<string, string | string[]>;
  const patch = coerceSettings(form);
  if (patch.timezone) {
    try { new Intl.DateTimeFormat('en', { timeZone: patch.timezone }); } catch { delete patch.timezone; }
  }
  await saveSettings(c.env, patch);
  await bumpCache(c.env);
  return c.redirect('/admin/settings?ok=1');
});

app.get('/admin/preview', async (c) => {
  const s = await getSettings(c.env, true);
  const d = await c.env.DB.prepare('SELECT run_date FROM candidates WHERE embedding IS NOT NULL ORDER BY run_date DESC LIMIT 1').first<{ run_date: string }>();
  if (!d) return page(c, <PreviewPage s={s} date={null} rows={[]} total={0} />);
  await ensureInterestEmbeddings(c.env, s);
  const profile = await loadProfile(c.env, s);
  const r = await c.env.DB.prepare('SELECT id, title, embedding, hf_upvotes FROM candidates WHERE run_date = ? AND embedding IS NOT NULL')
    .bind(d.run_date).all<{ id: string; title: string; embedding: string; hf_upvotes: number }>();
  const rows = (r.results ?? []).map((x) => ({ id: x.id, title: x.title, ...scorePaper(parseJSON<Vec>(x.embedding, []), profile, x.hf_upvotes) }))
    .sort((a, b) => b.sim - a.sim);
  return page(c, <PreviewPage s={s} date={d.run_date} rows={rows.slice(0, 40)} total={rows.length} />);
});

app.notFound(async (c) => page(c, <NotFound s={await getSettings(c.env)} />, 404));

app.onError((err, c) => {
  console.error(err);
  return c.text('Something went wrong. Please try again.', 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(tick(env, { budgetMs: 8 * 60_000 }).then((r) => {
      if (r) console.log(`tick: ${r.runDate} ${r.status}/${r.stage}${r.busy ? ' (busy)' : ''}`);
    }));
  },
};
