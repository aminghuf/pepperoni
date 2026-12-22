import type { FC } from 'hono/jsx';
import type { Item, Interest, Summary } from '../types';
import type { Settings } from '../settings';
import type { WeeklyContent } from '../prompts';
import { Bi, Layout, Paragraphs } from './layout';
import { fmtDate, hueFor, shortAuthors } from '../util';

const pad = (n: number) => String(n).padStart(2, '0');
const LEVEL = { 1: ['Accessible', 'ساده'], 2: ['Needs ML basics', 'نیاز به پایهٔ یادگیری ماشین'], 3: ['Specialist', 'تخصصی'] } as const;

const Chip: FC<{ label: string }> = ({ label }) => (
  <span class="chip" style={`--h:${hueFor(label)}`}>{label}</span>
);

const Meter: FC<{ score: number }> = ({ score }) => {
  const filled = Math.max(1, Math.min(5, Math.round(score * 5)));
  return (
    <span class="meter" title={`Relevance ${(score * 10).toFixed(1)} / 10`} aria-label={`Relevance ${(score * 10).toFixed(1)} out of 10`}>
      {[1, 2, 3, 4, 5].map((i) => <i class={i <= filled ? 'on' : ''} />)}
    </span>
  );
};

const DeepDive: FC<{ sm: Summary }> = ({ sm }) => {
  const rows: [keyof Summary['en'], string, string][] = [
    ['problem', 'Problem', 'مسئله'],
    ['method', 'How it works', 'روش'],
    ['results', 'Results', 'نتایج'],
    ['limitations', 'Limitations', 'محدودیت‌ها'],
    ['takeaway', 'Takeaway for you', 'نکتهٔ کاربردی برای شما'],
  ];
  return (
    <div class="deep-grid">
      {rows.filter(([k]) => sm.en[k] || sm.fa?.[k]).map(([k, en, fa]) => (
        <div class="deep-row">
          <Bi tag="h3" en={en} fa={fa} class="deep-h" />
          <Bi en={sm.en[k]} fa={sm.fa?.[k]} />
        </div>
      ))}
      {sm.glossary.length ? (
        <div class="deep-row glossary">
          <Bi tag="h3" en="Key terms" fa="اصطلاحات کلیدی" class="deep-h" />
          <dl>
            {sm.glossary.map((g) => (
              <>
                <dt>{g.term}</dt>
                <dd>{g.fa ? <><span class="l-en" lang="en">{g.en}</span><span class="l-fa" lang="fa" dir="rtl">{g.fa}</span></> : <span class="l-en l-only" lang="en">{g.en}</span>}</dd>
              </>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  );
};

export const PaperCard: FC<{ it: Item; admin?: boolean; fb?: number; open?: boolean; num?: number }> = ({ it, admin, fb, open, num }) => {
  const sm = it.summary;
  const tags = [...new Set([...(it.topic ? [it.topic] : []), ...(sm?.tags ?? [])])].slice(0, 4);
  const lvl = sm ? LEVEL[sm.difficulty as 1 | 2 | 3] : null;
  return (
    <article class="card" id={`p-${it.id}`} data-id={it.id} tabindex={-1}>
      <div class="card-rank" aria-hidden="true">{pad(num ?? it.rank)}</div>
      <div class="card-main">
        <div class="card-meta">
          {tags.map((t) => <Chip label={t} />)}
          <Meter score={it.score} />
          {sm ? <span class="meta-txt">{sm.read_minutes} min</span> : null}
          {lvl ? <span class="meta-txt"><span class="l-en">{lvl[0]}</span><span class="l-fa" dir="rtl">{lvl[1]}</span></span> : null}
          {it.hf_upvotes ? <span class="meta-txt" title="Hugging Face upvotes">▲ {it.hf_upvotes}</span> : null}
          {it.kind === 'classic' && it.year ? <span class="meta-txt badge classic" title="Older paper worth revisiting">{it.year} · {(it.citations ?? 0).toLocaleString('en')} citations</span> : null}
          {it.deep ? <span class="meta-txt badge" title="Summarised from the full paper, not just the abstract">full text</span> : null}
        </div>
        <h2 class="card-title"><a href={`/paper/${it.id}`}>{it.title}</a></h2>
        <div class="card-authors">{shortAuthors(it.authors)}{it.categories.length ? <span class="muted"> · {it.categories.slice(0, 3).join(', ')}</span> : null}</div>

        {sm ? (
          <>
            <div class="tldr"><Bi en={sm.en.tldr} fa={sm.fa?.tldr} /></div>
            <div class="why">
              <span class="why-label"><span class="l-en">Why it matters to you</span><span class="l-fa" dir="rtl">چرا برای شما مهم است</span></span>
              <Bi en={sm.en.why} fa={sm.fa?.why} />
            </div>
            <details class="explain" open={open}>
              <summary><span class="l-en">Simple explanation</span><span class="l-fa" dir="rtl">توضیح ساده</span></summary>
              <div class="explain-body"><Bi en={sm.en.simple} fa={sm.fa?.simple} /></div>
            </details>
            <details class="deep" open={open}>
              <summary><span class="l-en">Deep dive</span><span class="l-fa" dir="rtl">جزئیات بیشتر</span></summary>
              <DeepDive sm={sm} />
            </details>
          </>
        ) : (
          <div class="tldr fallback">
            <p class="muted small">Summary unavailable today, here is the abstract:</p>
            <p>{it.abstract}</p>
          </div>
        )}

        <div class="card-actions">
          <a href={`/paper/${it.id}`} class="act">Open</a>
          <a href={`https://arxiv.org/abs/${it.id}`} class="act" data-open target="_blank" rel="noopener">arXiv</a>
          <a href={`https://arxiv.org/pdf/${it.id}`} class="act" target="_blank" rel="noopener">PDF</a>
          {it.code_url ? <a href={it.code_url} class="act" target="_blank" rel="noopener">Code</a> : null}
          <button type="button" class="act" data-share={`/paper/${it.id}`}>Share</button>
          {sm && !sm.fa ? <button type="button" class="act fa-btn" data-fa-gen={`/api/fa/paper/${it.id}`} lang="fa" title="Generate the Persian version">نسخهٔ فارسی</button> : null}
          {admin ? (
            <span class="fb" data-fb={it.id}>
              <button type="button" data-signal="1" class={fb === 1 ? 'on' : ''} title="More like this">👍</button>
              <button type="button" data-signal="-1" class={fb === -1 ? 'on' : ''} title="Less like this">👎</button>
              <button type="button" data-signal="2" class={fb === 2 ? 'on' : ''} title="Save">★</button>
            </span>
          ) : null}
        </div>
        {admin && it.reason ? <p class="admin-note">Curator: {it.reason} · sim {it.score_sim.toFixed(3)} · llm {it.score_llm}</p> : null}
      </div>
      {it.thumb_url ? (
        <figure class="card-fig"><img src={`/fig/${it.id}`} alt="" loading="lazy" decoding="async" /></figure>
      ) : null}
    </article>
  );
};

export const WeeklyBanner: FC<{ w: WeeklyContent; date: string; compact?: boolean }> = ({ w, date, compact }) => (
  <section class="weekly-banner" data-weekly={date}>
    <div class="eyebrow"><span class="l-en">Weekly briefing · {fmtDate(date)}</span><span class="l-fa" dir="rtl">گزارش هفتگی</span></div>
    <Bi tag="h2" en={w.en.title} fa={w.fa?.title} class="weekly-title" />
    <div class={`l-en weekly-body${w.fa ? '' : ' l-only'}`} lang="en"><Paragraphs text={compact ? w.en.body.split(/\n\s*\n/)[0] : w.en.body} /></div>
    {w.fa ? <div class="l-fa weekly-body" lang="fa" dir="rtl"><Paragraphs text={compact ? w.fa.body.split(/\n\s*\n/)[0] : w.fa.body} /></div>
      : <button type="button" class="act fa-btn" data-fa-gen={`/api/fa/weekly/${date}${compact ? '?compact=1' : ''}`} lang="fa">نسخهٔ فارسی</button>}
    {!compact ? (
      <div class="themes">
        {w.en.themes.map((t, i) => (
          <div class="theme">
            <Bi tag="h3" en={t.name} fa={w.fa?.themes[i]?.name} />
            <Bi en={t.summary} fa={w.fa?.themes[i]?.summary} />
            <div class="theme-links">{t.paper_ids.map((id) => <a href={`/paper/${id}`}>{id}</a>)}</div>
          </div>
        ))}
      </div>
    ) : <a href={`/weekly/${date}`} class="more">Read the briefing →</a>}
  </section>
);

interface FeedProps {
  s: Settings;
  date: string | null;
  items: Item[];
  admin: boolean;
  fb: Map<string, number>;
  stats: { candidates?: number; fetched?: number; selected?: number; hfFallback?: boolean } | null;
  interests: Interest[];
  weekly: { date: string; content: WeeklyContent } | null;
  nav: { prev: string | null; next: string | null };
  home: boolean;
}

export const FeedPage: FC<FeedProps> = ({ s, date, items: all, admin, fb, stats, interests, weekly, nav, home }) => {
  const items = all.filter((i) => i.kind !== 'classic');
  const classics = all.filter((i) => i.kind === 'classic');
  return (
  <Layout s={s} path={home ? '/' : `/day/${date}`} admin={admin} title={home ? undefined : date ? fmtDate(date) : undefined}>
    <section class={`hero ${home ? '' : 'hero-small'}`}>
      <div class="wrap">
        <div class="eyebrow">
          <span class="l-en">{home ? "Today's edition" : 'Edition'}</span><span class="l-fa" dir="rtl">{home ? 'نسخهٔ امروز' : 'نسخه'}</span>
        </div>
        <h1 class="hero-date">
          <span class="l-en">{date ? fmtDate(date) : 'Coming soon'}</span>
          <span class="l-fa" dir="rtl">{date ? fmtDate(date, 'fa') : 'به‌زودی'}</span>
        </h1>
        {home ? <Bi en={s.taglineEn} fa={s.taglineFa} class="hero-tag" /> : null}
        {stats?.hfFallback ? <p class="edition-note">arXiv published no new papers today, so this edition comes from Hugging Face's trending papers.</p> : null}
        {stats && date ? (
          <div class="stats">
            {stats.fetched ? <div><b>{stats.fetched.toLocaleString('en')}</b><span>papers scanned</span></div> : null}
            {stats.hfFallback && stats.candidates ? <div><b>{stats.candidates}</b><span>trending on Hugging Face</span></div> : null}
            <div><b>{items.length}</b><span>picked for you</span></div>
            <div><b>{items.filter((i) => i.deep).length}</b><span>read in full</span></div>
            <div><b>2</b><span>languages</span></div>
          </div>
        ) : null}
        {home && interests.length ? (
          <div class="interest-strip" aria-label="Interests">
            {interests.filter((i) => i.kind === 'topic').map((i) => <Chip label={i.label} />)}
          </div>
        ) : null}
      </div>
    </section>

    <div class="wrap feed">
      {weekly && home ? <WeeklyBanner w={weekly.content} date={weekly.date} compact /> : null}
      {items.length ? (
        <>
          <div class="feed-head">
            <h2 class="section-title"><span class="l-en">Picked for you</span><span class="l-fa" dir="rtl">برگزیده برای شما</span></h2>
            <div class="feed-tools">
              <button type="button" class="act" data-expand-all>Expand all</button>
              <button type="button" class="act" data-hide-read>Hide read</button>
            </div>
          </div>
          <div class="cards">{items.map((it) => <PaperCard it={it} admin={admin} fb={fb.get(it.id)} />)}</div>
        </>
      ) : null}
      {classics.length ? (
        <section class="classics">
          <div class="feed-head">
            <h2 class="section-title"><span class="l-en">Worth revisiting</span><span class="l-fa" dir="rtl">ارزش دوباره خواندن</span></h2>
            <span class="muted small"><span class="l-en">Older, well-cited papers in your areas</span><span class="l-fa" dir="rtl">مقاله‌های قدیمی‌تر و پراستناد در حوزه‌های شما</span></span>
          </div>
          <div class="cards">{classics.map((it, i) => <PaperCard it={it} admin={admin} fb={fb.get(it.id)} num={i + 1} />)}</div>
        </section>
      ) : null}
      {!items.length && !classics.length ? (
        <div class="empty">
          <h2>The first edition is being prepared</h2>
          <p class="muted">Papers are fetched every morning. Check back soon, or subscribe by RSS.</p>
        </div>
      ) : null}
      <nav class="day-nav">
        {nav.prev ? <a href={`/day/${nav.prev}`}>← {nav.prev}</a> : <span />}
        <a href="/archive">Archive</a>
        {nav.next ? <a href={`/day/${nav.next}`}>{nav.next} →</a> : <span />}
      </nav>

      {home ? (
        <section class="how">
          <h2 class="section-title"><span class="l-en">How it works</span><span class="l-fa" dir="rtl">چطور کار می‌کند</span></h2>
          <ol class="how-steps">
            <li><b>Collect</b><span>Every morning, new papers from {s.categories.length} arXiv categories and Hugging Face Daily Papers.</span></li>
            <li><b>Match</b><span>Each abstract is embedded and compared with the interest profile; thumbs up and down sharpen it over time.</span></li>
            <li><b>Curate</b><span>DeepSeek re-ranks the top {s.rerankPool} for novelty and usefulness, keeping the list varied.</span></li>
            <li><b>Explain</b><span>The top {s.dailyCount} get a TL;DR, a plain-language explanation and a deep dive, in English and Persian. Once a week, a few older, well-cited papers join them.</span></li>
          </ol>
        </section>
      ) : null}
    </div>
  </Layout>
  );
};

export const PaperPage: FC<{ s: Settings; it: Item; admin: boolean; fb?: number; siblings: Item[] }> = ({ s, it, admin, fb, siblings }) => (
  <Layout s={s} path={`/paper/${it.id}`} admin={admin} title={it.title} description={it.summary?.en.tldr ?? it.abstract.slice(0, 200)}
    ogImage={it.thumb_url ? `${s.siteUrl.replace(/\/$/, '')}/fig/${it.id}` : undefined}>
    <div class="wrap narrow paper-page">
      <a class="back" href={`/day/${it.run_date}`}>← {fmtDate(it.run_date)}</a>
      <PaperCard it={it} admin={admin} fb={fb} open />
      <section class="abstract">
        <h2 class="section-title">Original abstract</h2>
        <p>{it.abstract}</p>
        <p class="muted small">Authors: {it.authors.join(', ')}</p>
      </section>
      {siblings.length ? (
        <section class="siblings">
          <h2 class="section-title">More from this edition</h2>
          <ul>{siblings.map((x) => <li><a href={`/paper/${x.id}`}>{x.title}</a>{x.summary ? <span class="muted"> — {x.summary.en.tldr}</span> : null}</li>)}</ul>
        </section>
      ) : null}
    </div>
  </Layout>
);

export const ArchivePage: FC<{ s: Settings; days: { run_date: string; n: number; top: string }[]; admin: boolean }> = ({ s, days, admin }) => {
  const byMonth = new Map<string, typeof days>();
  for (const d of days) {
    const m = d.run_date.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m)!.push(d);
  }
  return (
    <Layout s={s} path="/archive" admin={admin} title="Archive">
      <div class="wrap narrow">
        <h1 class="page-title">Archive</h1>
        {days.length ? [...byMonth.entries()].map(([m, list]) => (
          <section class="month">
            <h2 class="section-title">{new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h2>
            <ul class="archive-list">
              {list.map((d) => (
                <li><a href={`/day/${d.run_date}`}><span class="a-date">{d.run_date}</span><span class="a-top">{d.top}</span><span class="a-n">{d.n} papers</span></a></li>
              ))}
            </ul>
          </section>
        )) : <p class="muted">No editions yet.</p>}
      </div>
    </Layout>
  );
};

export const WeeklyPage: FC<{ s: Settings; w: { date: string; content: WeeklyContent } | null; list: string[]; admin: boolean }> = ({ s, w, list, admin }) => (
  <Layout s={s} path={w ? `/weekly/${w.date}` : '/weekly'} admin={admin} title="Weekly briefing">
    <div class="wrap narrow">
      <h1 class="page-title">Weekly briefing</h1>
      {w ? <WeeklyBanner w={w.content} date={w.date} /> : <p class="muted">The first weekly briefing will appear after a week of editions.</p>}
      {list.length > 1 ? (
        <section><h2 class="section-title">Earlier briefings</h2>
          <ul class="plain">{list.map((d) => <li><a href={`/weekly/${d}`}>{fmtDate(d)}</a></li>)}</ul></section>
      ) : null}
    </div>
  </Layout>
);

export const SearchPage: FC<{ s: Settings; q: string; items: Item[]; admin: boolean }> = ({ s, q, items, admin }) => (
  <Layout s={s} path="/search" admin={admin} title="Search">
    <div class="wrap narrow">
      <h1 class="page-title">Search</h1>
      <form class="search" action="/search" method="get" role="search">
        <input type="search" name="q" value={q} placeholder="LoRA, market making, Kubernetes autoscaling…" aria-label="Search papers" autofocus />
        <button type="submit" class="btn">Search</button>
      </form>
      {q ? <p class="muted">{items.length} result{items.length === 1 ? '' : 's'} for “{q}”</p> : null}
      <ul class="results">
        {items.map((it) => (
          <li>
            <a href={`/paper/${it.id}`} class="r-title">{it.title}</a>
            <div class="muted small">{it.run_date}{it.topic ? ` · ${it.topic}` : ''}</div>
            {it.summary ? <Bi en={it.summary.en.tldr} fa={it.summary.fa?.tldr} class="small" /> : null}
          </li>
        ))}
      </ul>
    </div>
  </Layout>
);

export const NotFound: FC<{ s: Settings }> = ({ s }) => (
  <Layout s={s} path="/404" title="Not found">
    <div class="wrap narrow empty"><h1>Not found</h1><p><a href="/">Back to today's edition</a></p></div>
  </Layout>
);
