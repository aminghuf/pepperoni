import { describe, it, expect } from 'vitest';
import { parseArxivRss, parseArxivAtom, extractArxivHtml } from '../src/sources/arxiv';
import { parseHFDaily, mergeCandidates } from '../src/sources/hf';
import { FIXTURE_RSS } from '../src/sources/fixture';
import { cosine, scorePaper, mmrSelect, blendScores, centroid, type Profile } from '../src/rank';
import { mockEmbed, QUERY_PREFIX } from '../src/embed';
import { normalizeSummary, mockSummary, extractJSONSafe } from './helpers';
import { coerceSettings, DEFAULT_SETTINGS, DEFAULT_INTERESTS } from '../src/settings';
import { buildTelegram } from '../src/deliver/telegram';
import { buildEmail } from '../src/deliver/email';
import { buildRss } from '../src/rss';
import { localParts, addDays, isArxivId, delatex } from '../src/util';
import { isPeak, costOf } from '../src/llm';
import type { Item } from '../src/types';
import { parseOpenAlex, rebuildAbstract } from '../src/sources/openalex';

describe('arXiv parsing', () => {
  it('parses the RSS listing', () => {
    const items = parseArxivRss(FIXTURE_RSS);
    expect(items).toHaveLength(14);
    expect(items[0]).toMatchObject({ id: '2612.10001', announce_type: 'new' });
    expect(items[0].abstract.startsWith('We fine-tune')).toBe(true);
    expect(items[0].authors).toEqual(['Ana Ruiz', 'Wei Chen', 'Omar Haddad']);
    expect(items[0].categories).toEqual(['q-fin.ST', 'cs.LG']);
  });

  it('handles entities, CDATA and replacements', () => {
    const xml = `<rss><channel><item><title>A &amp; B: &lt;fast&gt;</title><link>https://arxiv.org/abs/2501.00001</link>
      <description><![CDATA[arXiv:2501.00001v2 Announce Type: replace
Abstract: Uses <b>bold</b> &amp; more.]]></description><arxiv:announce_type>replace</arxiv:announce_type>
      <dc:creator>X Y and Z W</dc:creator></item></channel></rss>`;
    const [c] = parseArxivRss(xml);
    expect(c.title).toBe('A & B: <fast>');
    expect(c.abstract).toBe('Uses bold & more.');
    expect(c.announce_type).toBe('replace');
    expect(c.authors).toEqual(['X Y', 'Z W']);
  });

  it('parses the Atom API', () => {
    const xml = `<feed><entry><id>http://arxiv.org/abs/2106.09685v2</id><title>LoRA: Low-Rank
      Adaptation</title><summary> We propose LoRA. </summary><author><name>Edward Hu</name></author>
      <category term="cs.CL"/><category term="cs.LG"/></entry></feed>`;
    const [p] = parseArxivAtom(xml);
    expect(p).toMatchObject({ id: '2106.09685', title: 'LoRA: Low-Rank Adaptation', abstract: 'We propose LoRA.', authors: ['Edward Hu'], categories: ['cs.CL', 'cs.LG'] });
  });

  it('extracts full text and first figure from arXiv HTML', () => {
    const html = `<html><head><script>x()</script></head><body><nav>menu</nav><article class="ltx_document">
      <h1>Title</h1><p>Intro &amp; motivation.</p><figure class="ltx_figure"><img src="data:image/png;base64,AAAA" alt=""/></figure>
      <figure class="ltx_figure"><img src="2612.10001v1/logo.svg"/></figure>
      <figure class="ltx_figure"><img src="2612.10001v1/images/x1.png" alt=""/></figure>
      <p>Method.</p><section class="ltx_bibliography"><p>Refs</p></section></article></body></html>`;
    const r = extractArxivHtml(html, 'https://arxiv.org/html/2612.10001', 1000);
    expect(r.figure).toBe('https://arxiv.org/html/2612.10001v1/images/x1.png');
    expect(r.text).toContain('Intro & motivation.');
    expect(r.text).toContain('Method.');
    expect(r.text).not.toContain('Refs');
    expect(r.text).not.toContain('menu');
  });
});

describe('Hugging Face', () => {
  const json = [
    { paper: { id: '2612.10001', title: 'T', summary: 'S', upvotes: 40, githubRepo: 'https://github.com/a/b', mediaUrls: ['https://x/y.mp4', 'https://x/fig.png'] } },
    { paper: { id: '2612.99999', title: 'HF only', summary: 'Popular', upvotes: 90 } },
    { paper: { id: 'not-an-id', title: 'bad' } },
  ];
  it('parses and merges', () => {
    const hf = parseHFDaily(json);
    expect(hf).toHaveLength(2);
    expect(hf[0].thumb_url).toBe('https://x/fig.png');
    const merged = mergeCandidates(parseArxivRss(FIXTURE_RSS), hf, true);
    expect(merged.find((c) => c.id === '2612.10001')).toMatchObject({ hf_upvotes: 40, code_url: 'https://github.com/a/b' });
    expect(merged.some((c) => c.id === '2612.99999')).toBe(true);
    expect(mergeCandidates(parseArxivRss(FIXTURE_RSS), hf, false).some((c) => c.id === '2612.99999')).toBe(false);
  });
});

describe('ranking', () => {
  const embed = (t: string) => mockEmbed(t);
  const profile: Profile = {
    topics: DEFAULT_INTERESTS.filter((i) => i.kind === 'topic').map((i) => ({ label: i.label, weight: i.weight, vec: embed(`${QUERY_PREFIX}${i.label}: ${i.description}`) })),
    seeds: [], excludes: [], liked: null, disliked: null, baseline: null, feedbackWeight: 0.15,
  };
  const papers = parseArxivRss(FIXTURE_RSS).map((p) => ({ ...p, vec: embed(`${p.title}. ${p.abstract}`) }));

  it('ranks on-topic papers above off-topic ones', () => {
    const scored = papers.map((p) => ({ id: p.id, ...scorePaper(p.vec, profile) })).sort((a, b) => b.sim - a.sim);
    const pos = (id: string) => scored.findIndex((s) => s.id === id);
    // Protein folding and medical imaging should be near the bottom.
    expect(pos('2612.10008')).toBeGreaterThanOrEqual(7);
    expect(pos('2612.10011')).toBeGreaterThanOrEqual(7);
  });

  it('exclusions push papers down', () => {
    const p = papers.find((x) => x.id === '2612.10003')!;
    const base = scorePaper(p.vec, profile).sim;
    const withEx = scorePaper(p.vec, { ...profile, excludes: [{ label: 'k8s', vec: p.vec }] }).sim;
    expect(withEx).toBeLessThan(base);
  });

  it('feedback shifts scores towards liked papers', () => {
    const P: Profile = { topics: [{ label: 't', vec: [1, 0, 0, 0], weight: 1 }], seeds: [], excludes: [], liked: null, disliked: null, baseline: null, feedbackWeight: 0.15 };
    const target = [0.7, 0.7, 0, 0];
    const offTopic = [0.2, 0, 1, 0];
    const withLike: Profile = { ...P, liked: [0.6, 0.8, 0, 0], baseline: [0.5, 0, 0.86, 0] };
    expect(scorePaper(target, withLike).sim).toBeGreaterThan(scorePaper(target, P).sim);
    expect(scorePaper(offTopic, withLike).sim).toBeLessThan(scorePaper(offTopic, P).sim);
    const withDislike: Profile = { ...P, disliked: [0.6, 0.8, 0, 0], baseline: [0.5, 0, 0.86, 0] };
    expect(scorePaper(target, withDislike).sim).toBeLessThan(scorePaper(target, P).sim);
  });

  it('MMR avoids near-duplicates', () => {
    const v = [1, 0, 0];
    const items = [
      { id: 'a', score: 1, vec: v }, { id: 'b', score: 0.99, vec: v }, { id: 'c', score: 0.8, vec: [0, 1, 0] },
    ];
    expect(mmrSelect(items, 2, 0.6).map((x) => x.id)).toEqual(['a', 'c']);
    expect(mmrSelect(items, 2, 1).map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('blends LLM and similarity scores', () => {
    const m = blendScores([{ id: 'a', sim: 0.9, llm: 2 }, { id: 'b', sim: 0.6, llm: 10 }]);
    expect(m.get('b')!).toBeGreaterThan(m.get('a')!);
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
  });
});

describe('summaries', () => {
  it('normalises a valid answer', () => {
    const s = normalizeSummary({ ...mockSummary('X'), difficulty: 7, read_minutes: '9', tags: ['a', 1, 'b'] });
    expect(s.difficulty).toBe(3);
    expect(s.read_minutes).toBe(9);
    expect(s.tags).toEqual(['a', 'b']);
  });
  it('rejects an answer without Persian', () => {
    const m = mockSummary('X');
    expect(() => normalizeSummary({ ...m, fa: {} })).toThrow(/Persian/);
  });
  it('recovers JSON wrapped in prose', () => {
    expect(extractJSONSafe('Sure! {"a": 1} done')).toEqual({ a: 1 });
    expect(extractJSONSafe('   ')).toBeNull();
  });
});

describe('settings', () => {
  it('coerces form values and clamps', () => {
    const p = coerceSettings({ dailyCount: '99', includeHF: undefined, categories: 'cs.AI, cs.LG\nq-fin.TR', diversity: '0.1', siteTitle: ' Feed ' });
    expect(p.dailyCount).toBe(30);
    expect(p.includeHF).toBe(false);
    expect(p.categories).toEqual(['cs.AI', 'cs.LG', 'q-fin.TR']);
    expect(p.diversity).toBe(0.3);
    expect(p.siteTitle).toBe('Feed');
    expect('cacheVersion' in p).toBe(false);
  });
});

describe('time and cost', () => {
  it('computes local dates', () => {
    const d = new Date('2026-12-21T22:30:00Z');
    expect(localParts(d, 'UTC')).toMatchObject({ date: '2026-12-21', hour: 22, minute: 30, weekday: 1 });
    expect(localParts(d, 'Asia/Tehran').date).toBe('2026-12-22');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(isArxivId('2612.10001')).toBe(true);
    expect(isArxivId('../etc')).toBe(false);
  });
  it('applies DeepSeek peak pricing', () => {
    expect(isPeak(new Date('2026-12-21T07:00:00Z'))).toBe(true);  // Monday 07:00
    expect(isPeak(new Date('2026-12-21T05:00:00Z'))).toBe(false);
    expect(isPeak(new Date('2026-12-20T07:00:00Z'))).toBe(false); // Sunday
    const c = costOf(DEFAULT_SETTINGS, 0, 1_000_000, 1_000_000, new Date('2026-12-21T05:00:00Z'));
    expect(c).toBeCloseTo(0.75);
  });
});

describe('delivery', () => {
  const item = (i: number): Item => ({
    id: `2612.1000${i}`, run_date: '2026-12-21', rank: i, status: 'ready', attempts: 0, deep: 0, title: `Paper <${i}> & co`, abstract: 'abs',
    authors: ['A', 'B'], categories: ['cs.LG'], hf_upvotes: 0, code_url: null, thumb_url: null, score_sim: 0.5, score_llm: 8, score: 0.8,
    topic: 'Quant trading', reason: null, summary: mockSummary('T'), model: 'm', prompt_version: 'v1', created_at: '',
    kind: 'daily', year: null, citations: null,
  });
  it('splits Telegram messages under the limit and escapes HTML', () => {
    const msgs = buildTelegram(DEFAULT_SETTINGS, '2026-12-21', Array.from({ length: 30 }, (_, i) => item(i + 1)), null);
    expect(msgs.length).toBeGreaterThan(1);
    for (const m of msgs) expect(m.length).toBeLessThanOrEqual(4096);
    expect(msgs.join('')).toContain('Paper &lt;1&gt; &amp; co');
  });
  it('builds a bilingual email', () => {
    const e = buildEmail(DEFAULT_SETTINGS, '2026-12-21', [item(1)], null);
    expect(e.subject).toContain('Daily Research Feed');
    expect(e.html).toContain('direction:rtl');
    expect(e.html).toContain('https://feed.aminghuf.com/paper/2612.10001');
    expect(e.text).toContain('#1');
  });
  it('builds valid-looking RSS in both languages', () => {
    const en = buildRss(DEFAULT_SETTINGS, [item(1)], 'en');
    const fa = buildRss(DEFAULT_SETTINGS, [item(1)], 'fa');
    expect(en).toContain('<rss version="2.0"');
    expect(fa).toContain('dir="rtl"');
    expect(fa).toContain('<language>fa</language>');
  });
});

describe('OpenAlex (older papers)', () => {
  it('rebuilds inverted-index abstracts', () => {
    expect(rebuildAbstract({ world: [1], hello: [0], again: [2] })).toBe('hello world again');
    expect(rebuildAbstract(null)).toBe('');
  });
  it('keeps only arXiv papers with an abstract', () => {
    const long = Object.fromEntries('we study low rank adapters for large models and show strong results across many benchmarks with careful ablations'.split(' ').map((w, i) => [`${w}${i}`, [i]]));
    const r = parseOpenAlex({ results: [
      { title: 'LoRA', publication_year: 2021, cited_by_count: 9000, ids: { arxiv: 'https://arxiv.org/abs/2106.09685' }, authorships: [{ author: { display_name: 'Edward Hu' } }], abstract_inverted_index: long },
      { title: 'No arXiv', publication_year: 2020, cited_by_count: 50, ids: {}, abstract_inverted_index: long },
      { title: 'No abstract', publication_year: 2020, cited_by_count: 50, ids: { arxiv: 'https://arxiv.org/abs/2001.00001' }, abstract_inverted_index: null },
    ] });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: '2106.09685', year: 2021, citations: 9000, authors: ['Edward Hu'] });
  });
  it('renders older papers in their own section of the email', () => {
    const base = { id: '2106.09685', run_date: '2026-12-18', rank: 101, status: 'ready', attempts: 0, deep: 0, title: 'LoRA', abstract: 'a', authors: ['E'], categories: [],
      hf_upvotes: 0, code_url: null, thumb_url: null, score_sim: 0.5, score_llm: 0, score: 0.5, topic: 'LLM fine-tuning', reason: null, summary: mockSummary('LoRA'),
      model: 'm', prompt_version: 'v1', created_at: '', kind: 'classic', year: 2021, citations: 9000 } as Item;
    const e = buildEmail(DEFAULT_SETTINGS, '2026-12-18', [base], null);
    expect(e.html).toContain('Worth revisiting');
    expect(e.html).toContain('9,000 citations');
    expect(e.html).toContain('0 papers picked for you');
    const t = buildTelegram(DEFAULT_SETTINGS, '2026-12-18', [base], null).join('\n');
    expect(t).toContain('Worth revisiting');
  });
});

describe('English-only with on-demand Persian', () => {
  it('generates English-only prompts and accepts English-only answers', async () => {
    const { summarySystem, weeklySystem } = await import('../src/prompts');
    expect(summarySystem('p', false)).not.toContain('"fa"');
    expect(summarySystem('p', true)).toContain('"fa"');
    expect(weeklySystem('p', false)).not.toContain('"fa"');
    const s = normalizeSummary({ ...mockSummary('X'), fa: undefined }, false);
    expect(s.fa).toBeNull();
    expect(s.en.tldr).toBeTruthy();
  });
  it('merges a Persian translation, glossary included', async () => {
    const { applySummaryTranslation, mockTranslation } = await import('../src/prompts');
    const base = { ...mockSummary('X'), fa: null };
    const out = applySummaryTranslation(base, mockTranslation(base));
    expect(out.fa?.tldr).toMatch(/[\u0600-\u06FF]/);
    expect(out.glossary[0].fa).toBe('تعریف آزمایشی');
    expect(() => applySummaryTranslation(base, { fa: {} })).toThrow(/incomplete/);
  });
  it('falls back to English in email, Telegram and the Persian RSS', () => {
    const it0 = { id: '2612.10001', run_date: '2026-12-21', rank: 1, status: 'ready', attempts: 0, deep: 0, title: 'T', abstract: 'a', authors: ['A'],
      categories: [], hf_upvotes: 0, code_url: null, thumb_url: null, score_sim: 0.5, score_llm: 8, score: 0.8, topic: 'X', reason: null,
      summary: { ...mockSummary('T'), fa: null }, model: 'm', prompt_version: 'v2', created_at: '', kind: 'daily', year: null, citations: null } as Item;
    const e = buildEmail(DEFAULT_SETTINGS, '2026-12-21', [it0], null);
    expect(e.html).not.toContain('خلاصه:');
    expect(e.html).toContain(it0.summary!.en.tldr);
    expect(buildTelegram(DEFAULT_SETTINGS, '2026-12-21', [it0], null).join('')).not.toContain('🇮🇷');
    const fa = buildRss(DEFAULT_SETTINGS, [it0], 'fa');
    expect(fa).toContain(it0.summary!.en.tldr);
    expect(fa).not.toContain('dir="rtl"');
  });
  it('defaults to English display and on-demand Persian', () => {
    expect(DEFAULT_SETTINGS.defaultLang).toBe('en');
    expect(DEFAULT_SETTINGS.persianMode).toBe('onDemand');
  });
});

describe('Telegram channel post', () => {
  it('lists every paper with links, older papers separately, under the size limit', async () => {
    const { buildTelegramChannel } = await import('../src/deliver/telegram');
    const mk = (i: number, kind = 'daily'): Item => ({
      id: `2612.${String(20000 + i)}`, run_date: '2026-12-21', rank: kind === 'classic' ? 100 + i : i, status: 'ready', attempts: 0, deep: 0,
      title: `Paper ${i} <b>`, abstract: 'a', authors: ['A'], categories: [], hf_upvotes: 0, code_url: null, thumb_url: null, score_sim: 0.5,
      score_llm: 8, score: 0.8, topic: 'Quant trading', reason: null, summary: { ...mockSummary('T'), fa: null }, model: 'm', prompt_version: 'v2',
      created_at: '', kind, year: kind === 'classic' ? 2021 : null, citations: kind === 'classic' ? 500 : null,
    });
    const items = [...Array.from({ length: 10 }, (_, i) => mk(i + 1)), mk(1, 'classic')];
    const msgs = buildTelegramChannel(DEFAULT_SETTINGS, '2026-12-21', items, null);
    const all = msgs.join('\n');
    for (const m of msgs) expect(m.length).toBeLessThanOrEqual(4096);
    expect(all).toContain('10 papers picked today');
    expect(all).toContain('href="https://feed.aminghuf.com/paper/2612.20001"');
    expect(all).toContain('href="https://feed.aminghuf.com/day/2026-12-21"');
    expect(all).toContain('Paper 1 &lt;b&gt;');
    expect(all).toContain('Worth revisiting');
    expect(all.indexOf('<b>10.</b>')).toBeLessThan(all.indexOf('Worth revisiting'));
  });
});

describe('Telegraph article', () => {
  const ALLOWED = new Set(['a', 'aside', 'b', 'blockquote', 'br', 'code', 'em', 'figcaption', 'figure', 'h3', 'h4', 'hr', 'i', 'iframe', 'img', 'li', 'ol', 'p', 'pre', 's', 'strong', 'u', 'ul', 'video']);
  type N = string | { tag: string; attrs?: Record<string, string>; children?: N[] };
  const tags = (ns: N[], out = new Set<string>()) => { for (const n of ns) if (typeof n !== 'string') { out.add(n.tag); tags(n.children ?? [], out); } return out; };
  const mk = (i: number, kind = 'daily'): Item => ({
    id: `2612.${String(30000 + i)}`, run_date: '2026-12-21', rank: i, status: 'ready', attempts: 0, deep: 0, title: `Paper ${i}`, abstract: 'a'.repeat(300),
    authors: ['A', 'B'], categories: [], hf_upvotes: 0, code_url: i === 1 ? 'https://github.com/x/y' : null, thumb_url: i === 1 ? 'https://arxiv.org/x.png' : null,
    score_sim: 0.5, score_llm: 8, score: 0.8, topic: 'Quant trading', reason: null, summary: { ...mockSummary('T'), fa: i === 2 ? mockSummary('T').fa : null },
    model: 'm', prompt_version: 'v2', created_at: '', kind, year: kind === 'classic' ? 2020 : null, citations: kind === 'classic' ? 900 : null,
  });
  it('uses only Telegraph tags, links everything and stays under 64 KB', async () => {
    const { buildArticle, articleTitle } = await import('../src/deliver/telegraph');
    const items = [...Array.from({ length: 10 }, (_, i) => mk(i + 1)), mk(11, 'classic')];
    const nodes = buildArticle(DEFAULT_SETTINGS, '2026-12-21', items, null, 851) as N[];
    for (const t of tags(nodes)) expect(ALLOWED.has(t)).toBe(true);
    const json = JSON.stringify(nodes);
    expect(json.length).toBeLessThan(64 * 1024);
    expect(json).toContain('https://feed.aminghuf.com/fig/2612.30001');
    expect(json).toContain('https://github.com/x/y');
    expect(json).toContain('Worth revisiting');
    expect(json).toContain('from 851 new');
    expect(articleTitle(DEFAULT_SETTINGS, '2026-12-21')).toBe('Daily Research Feed — Monday, 21 December 2026');
  });
  it('leads the channel post with the article', async () => {
    const { buildTelegramChannel } = await import('../src/deliver/telegram');
    const msgs = buildTelegramChannel(DEFAULT_SETTINGS, '2026-12-21', [mk(1), mk(2)], null, 'https://telegra.ph/Daily-12-21');
    expect(msgs[0]).toContain('href="https://telegra.ph/Daily-12-21"');
    expect(msgs[0].indexOf('telegra.ph')).toBeLessThan(msgs[0].indexOf('/paper/'));
  });
});

describe('LaTeX accents in names', () => {
  it('converts common accents', () => {
    expect(delatex('Isma\\"el Rousseau')).toBe('Ismaël Rousseau');
    expect(delatex("Jos{\\'e} Garc\\'{i}a")).toBe('José García');
    expect(delatex('M\\"{u}ller, {\\v S}koda, Fran\\c{c}ois')).toBe('Müller, Škoda, François');
    expect(delatex('Plain Name')).toBe('Plain Name');
  });
});

describe('Hugging Face fallback edition', () => {
  it('carries the edition note into email, Telegram, channel post and article', async () => {
    const { HF_NOTE } = await import('../src/pipeline');
    const { buildTelegramChannel } = await import('../src/deliver/telegram');
    const { buildArticle } = await import('../src/deliver/telegraph');
    const s = { ...DEFAULT_SETTINGS, editionNote: HF_NOTE };
    const it0 = { id: '2612.40001', run_date: '2026-12-22', rank: 1, status: 'ready', attempts: 0, deep: 0, title: 'T', abstract: 'a', authors: ['A'],
      categories: [], hf_upvotes: 12, code_url: null, thumb_url: null, score_sim: 0.5, score_llm: 8, score: 0.8, topic: 'X', reason: null,
      summary: { ...mockSummary('T'), fa: null }, model: 'm', prompt_version: 'v2', created_at: '', kind: 'daily', year: null, citations: null } as Item;
    expect(buildEmail(s, '2026-12-22', [it0], null).html).toContain('Hugging Face');
    expect(buildTelegram(s, '2026-12-22', [it0], null)[0]).toContain('Hugging Face');
    expect(buildTelegramChannel(s, '2026-12-22', [it0], null, 'https://telegra.ph/x')[0]).toContain('Hugging Face');
    expect(buildTelegramChannel(s, '2026-12-22', [it0], null)[0]).toContain('Hugging Face');
    expect(JSON.stringify(buildArticle(s, '2026-12-22', [it0], null))).toContain('Hugging Face');
    expect(buildEmail(DEFAULT_SETTINGS, '2026-12-22', [it0], null).html).not.toContain("Hugging Face's trending");
  });
  it('is on by default and editionNote is never a saved setting', () => {
    expect(DEFAULT_SETTINGS.hfFallback).toBe(true);
    expect('editionNote' in coerceSettings({ editionNote: 'x' })).toBe(false);
  });
});
