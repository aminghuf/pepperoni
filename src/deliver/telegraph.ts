import type { Env, Item } from '../types';
import type { Settings } from '../settings';
import type { WeeklyContent } from '../prompts';
import { fmtDate, shortAuthors } from '../util';

/**
 * Daily edition as a Telegraph article (telegra.ph): opens as an Instant View
 * page inside Telegram. Docs: https://telegra.ph/api
 */

export type TNode = string | { tag: string; attrs?: Record<string, string>; children?: TNode[] };

const API = 'https://api.telegra.ph';

const p = (...children: TNode[]): TNode => ({ tag: 'p', children });
const h3 = (text: string): TNode => ({ tag: 'h3', children: [text] });
const h4 = (text: string): TNode => ({ tag: 'h4', children: [text] });
const b = (text: string): TNode => ({ tag: 'strong', children: [text] });
const i = (text: string): TNode => ({ tag: 'em', children: [text] });
const a = (href: string, text: string): TNode => ({ tag: 'a', attrs: { href }, children: [text] });

function paragraphs(text: string): TNode[] {
  return text.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean).map((x) => p(x));
}

function links(url: string, it: Item): TNode {
  const parts: TNode[] = [a(`${url}/paper/${encodeURIComponent(it.id)}`, 'Explained on the feed'), ' · ',
    a(`https://arxiv.org/abs/${it.id}`, 'arXiv'), ' · ', a(`https://arxiv.org/pdf/${it.id}`, 'PDF')];
  if (it.code_url) parts.push(' · ', a(it.code_url, 'Code'));
  if (!it.summary?.fa) parts.push(' · ', a(`${url}/paper/${encodeURIComponent(it.id)}`, 'نسخهٔ فارسی'));
  return p(...parts);
}

function paperNodes(url: string, it: Item, label: string): TNode[] {
  const sm = it.summary;
  const meta = [shortAuthors(it.authors), it.topic, it.kind === 'classic' && it.year ? `${it.year} · ${(it.citations ?? 0).toLocaleString('en')} citations` : null,
    sm ? `${sm.read_minutes} min read` : null].filter(Boolean).join(' · ');
  const out: TNode[] = [{ tag: 'hr' }, h3(`${label} ${it.title}`), p(i(meta))];
  if (it.thumb_url) out.push({ tag: 'figure', children: [{ tag: 'img', attrs: { src: `${url}/fig/${encodeURIComponent(it.id)}` } }] });
  if (!sm) {
    out.push(p(it.abstract), links(url, it));
    return out;
  }
  out.push(p(b('TL;DR  '), sm.en.tldr));
  out.push({ tag: 'blockquote', children: [b('Why it matters to you: '), sm.en.why] });
  out.push(h4('In plain words'), ...paragraphs(sm.en.simple));
  const rows: [keyof typeof sm.en, string][] = [['problem', 'Problem'], ['method', 'How it works'], ['results', 'Results'], ['limitations', 'Limitations'], ['takeaway', 'Takeaway for you']];
  const details = rows.filter(([k]) => sm.en[k]).map(([k, t]): TNode => ({ tag: 'li', children: [b(`${t}: `), sm.en[k]] }));
  if (details.length) out.push({ tag: 'ul', children: details });
  if (sm.glossary.length) out.push(p(b('Key terms: '), sm.glossary.map((g) => `${g.term} — ${g.en}`).join('; ')));
  if (sm.fa) out.push({ tag: 'aside', children: [sm.fa.tldr] });
  out.push(links(url, it));
  return out;
}

export function articleTitle(s: Settings, date: string): string {
  return `${s.siteTitle} — ${fmtDate(date)}`.slice(0, 256);
}

export function buildArticle(s: Settings, date: string, items: Item[], weekly: WeeklyContent | null, scanned?: number): TNode[] {
  const url = s.siteUrl.replace(/\/$/, '');
  const daily = items.filter((x) => x.kind !== 'classic');
  const classics = items.filter((x) => x.kind === 'classic');
  const intro = `${daily.length} papers picked${scanned ? ` from ${scanned.toLocaleString('en')} new on arXiv and Hugging Face` : ''}, ranked against my interests and explained simply.`;
  const nodes: TNode[] = [p(intro, ' ', a(`${url}/day/${date}`, 'Open the full edition'), ' · ', a(`${url}/rss.xml`, 'RSS'))];
  if (s.editionNote) nodes.push({ tag: 'aside', children: [s.editionNote] });
  if (daily.length) {
    nodes.push({ tag: 'ol', children: daily.map((it): TNode => ({ tag: 'li', children: [it.title, it.topic ? ` (${it.topic})` : ''] })) });
  }
  if (weekly) {
    nodes.push({ tag: 'hr' }, h3(`Weekly briefing: ${weekly.en.title}`), ...paragraphs(weekly.en.body));
    if (weekly.en.themes.length) {
      nodes.push({ tag: 'ul', children: weekly.en.themes.map((t): TNode => ({ tag: 'li', children: [b(`${t.name}: `), t.summary] })) });
    }
  }
  daily.forEach((it, k) => nodes.push(...paperNodes(url, it, `${k + 1}.`)));
  if (classics.length) {
    nodes.push({ tag: 'hr' }, h3('Worth revisiting'), p(i('Older, well-cited papers in the same areas.')));
    classics.forEach((it) => nodes.push(...paperNodes(url, it, '📜')));
  }
  nodes.push({ tag: 'hr' }, p(i('Summaries are generated with DeepSeek and can contain mistakes: check the paper before relying on a number. '), a(url, url.replace(/^https?:\/\//, ''))));
  return nodes;
}

async function call<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${API}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; error?: string } | null;
  if (!res.ok || !json?.ok) throw new Error(`Telegraph ${method}: ${json?.error ?? res.status}`);
  return json.result as T;
}

/** The feed's Telegraph account token, created on first use and kept in D1 (never shown in the admin UI). */
async function token(env: Env, s: Settings): Promise<string> {
  const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'telegraphToken'`).first<{ value: string }>();
  if (row) return JSON.parse(row.value) as string;
  const acc = await call<{ access_token: string }>('createAccount', {
    short_name: s.siteTitle.slice(0, 32), author_name: s.siteTitle.slice(0, 128), author_url: s.siteUrl,
  });
  await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('telegraphToken', ?) ON CONFLICT(key) DO NOTHING`).bind(JSON.stringify(acc.access_token)).run();
  return acc.access_token;
}

export interface Article { path: string; url: string }

/** Create the day's article, or update it in place if it already exists. */
export async function publishArticle(env: Env, s: Settings, date: string, items: Item[], weekly: WeeklyContent | null,
  existing?: Article | null, scanned?: number): Promise<Article> {
  const body = {
    access_token: await token(env, s),
    title: articleTitle(s, date),
    author_name: s.siteTitle.slice(0, 128),
    author_url: s.siteUrl,
    content: buildArticle(s, date, items, weekly, scanned),
    return_content: false,
  };
  const r = existing?.path ? await call<Article>(`editPage/${existing.path}`, body) : await call<Article>('createPage', body);
  return { path: r.path, url: r.url };
}
