import type { Child, FC } from 'hono/jsx';
import { raw } from 'hono/html';
import type { Interest, RunRow } from '../types';
import type { Settings } from '../settings';
import { parseJSON } from '../util';

const STAGES = ['fetch', 'embed', 'rerank', 'classics', 'summarize', 'weekly', 'deliver', 'done'];

export const AdminLayout: FC<{ s: Settings; path: string; title: string; children?: Child; flash?: string }> = ({ s, path, title, children, flash }) => (
  <html lang="en" data-theme="auto">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <title>{title} · Admin · {s.siteTitle}</title>
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400&family=Fraunces:opsz,wght@9..144,600&display=swap" />
      <link rel="stylesheet" href="/styles.css?v=7" />
      <script>{raw(`(function(){try{var t=localStorage.getItem('theme');if(t)document.documentElement.dataset.theme=t;}catch(e){}})();`)}</script>
    </head>
    <body class="admin">
      <header class="masthead">
        <div class="wrap masthead-row">
          <a class="brand" href="/admin"><span class="brand-mark">◆</span><span class="brand-name">Admin</span></a>
          <nav class="nav">
            {[['/admin', 'Dashboard'], ['/admin/interests', 'Interests'], ['/admin/settings', 'Settings'], ['/admin/preview', 'Preview']].map(([h, l]) => (
              <a href={h} aria-current={path === h ? 'page' : undefined}>{l}</a>
            ))}
            <a href="/" target="_blank">View site ↗</a>
          </nav>
          <form method="post" action="/admin/logout" class="controls">
            <button type="button" class="icon-btn" data-toggle-theme title="Toggle dark mode">◐</button>
            <button class="btn ghost small" type="submit">Log out</button>
          </form>
        </div>
      </header>
      <main class="wrap admin-main">
        {flash ? <div class="flash">{flash}</div> : null}
        <h1 class="page-title">{title}</h1>
        {children}
      </main>
      <script src="/app.js?v=6" defer></script>
      <script src="/admin.js?v=7" defer></script>
    </body>
  </html>
);

export const LoginPage: FC<{ s: Settings; error?: string; configured: boolean }> = ({ s, error, configured }) => (
  <html lang="en" data-theme="auto">
    <head>
      <meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="robots" content="noindex" />
      <title>Log in · {s.siteTitle}</title>
      <link rel="stylesheet" href="/styles.css?v=7" />
    </head>
    <body class="admin login-body">
      <form class="login card-box" method="post" action="/admin/login">
        <div class="brand"><span class="brand-mark">◆</span><span class="brand-name">{s.siteTitle}</span></div>
        <h1>Admin</h1>
        {!configured ? <p class="error">ADMIN_PASSWORD and SESSION_SECRET secrets are not set. Set them with wrangler, then reload.</p> : null}
        {error ? <p class="error">{error}</p> : null}
        <label>Password<input type="password" name="password" autocomplete="current-password" required autofocus /></label>
        <button class="btn" type="submit">Log in</button>
      </form>
    </body>
  </html>
);

export const Dashboard: FC<{ s: Settings; runs: RunRow[]; today: string; checks: [string, boolean, string][] }> = ({ s, runs, today, checks }) => {
  const cur = runs.find((r) => r.run_date === today);
  const totalCost = runs.reduce((a, r) => a + r.cost_usd, 0);
  return (
    <AdminLayout s={s} path="/admin" title="Dashboard">
      <section class="grid-2">
        <div class="card-box">
          <h2>Today · {today}</h2>
          <div id="run-status" data-today={today}>
            <div class="stagebar">
              {STAGES.map((st) => {
                const idx = STAGES.indexOf(cur?.stage ?? '');
                const i = STAGES.indexOf(st);
                const cls = !cur ? '' : cur.status === 'failed' && i === idx ? 'err' : i < idx || cur.status === 'done' ? 'ok' : i === idx ? 'now' : '';
                return <span class={`stage ${cls}`} data-stage={st}>{st}</span>;
              })}
            </div>
            <p class="muted" id="run-line">
              {cur ? `Status: ${cur.status} · stage: ${cur.stage} · cost $${cur.cost_usd.toFixed(4)}${cur.error ? ` · last error: ${cur.error}` : ''}`
                : `Not started. Scheduled daily at ${String(s.runHour).padStart(2, '0')}:${String(s.runMinute).padStart(2, '0')} (${s.timezone}).`}
            </p>
          </div>
          <div class="btn-row">
            <button class="btn" data-run="start">Run now</button>
            <button class="btn ghost" data-run="reset" data-confirm="Delete today's results and run again from scratch?">Reset &amp; re-run today</button>
          </div>
          <div class="btn-row backfill">
            <label class="muted small">Test with a past day <input type="date" id="backfill-date" max={today} /></label>
            <button class="btn ghost small" data-run="backfill">Build that edition</button>
          </div>
          <pre class="log" id="run-log" hidden></pre>
        </div>
        <div class="card-box">
          <h2>Setup checks</h2>
          <ul class="checks">
            {checks.map(([name, ok, hint]) => <li class={ok ? 'ok' : 'bad'}><b>{ok ? '✓' : '✗'} {name}</b>{!ok ? <span class="muted"> — {hint}</span> : null}</li>)}
          </ul>
          <div class="btn-row">
            <button class="btn ghost small" data-test="email">Send test email</button>
            <button class="btn ghost small" data-test="telegram">Send test Telegram</button>
            <button class="btn ghost small" data-test="article">Build article (no post)</button>
            <button class="btn ghost small" data-test="channel" data-confirm="This posts publicly to your channel. Continue?">Post today to channel</button>
          </div>
          <p class="muted small" id="test-out" />
        </div>
      </section>

      <section class="card-box">
        <h2>Recent runs <span class="muted small">· ${totalCost.toFixed(3)} total over {runs.length} runs</span></h2>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Date</th><th>Status</th><th>Stage</th><th>Candidates</th><th>Picked</th><th>Summarised</th><th>Tokens in/out</th><th>Cost</th><th>Delivery</th><th /></tr></thead>
            <tbody>
              {runs.map((r) => {
                const st = parseJSON<Record<string, unknown>>(r.stats, {});
                const del = (st.delivery ?? {}) as Record<string, { status: string }>;
                const log = parseJSON<{ t: string; m: string }[]>(r.log, []);
                return (
                  <tr>
                    <td><a href={`/day/${r.run_date}`} target="_blank">{r.run_date}</a></td>
                    <td><span class={`pill ${r.status}`}>{r.status}</span></td>
                    <td>{r.stage}</td>
                    <td>{String(st.candidates ?? '–')}</td>
                    <td>{String(st.selected ?? '–')}</td>
                    <td>{String(st.summarized ?? '–')}{st.failedSummaries ? ` (${st.failedSummaries} failed)` : ''}</td>
                    <td class="mono">{r.tokens_in.toLocaleString('en')} / {r.tokens_out.toLocaleString('en')}</td>
                    <td class="mono">${r.cost_usd.toFixed(4)}</td>
                    <td>{Object.entries(del).map(([k, v]) => `${k}: ${v.status}`).join(', ') || '–'}</td>
                    <td><details><summary>log</summary><pre class="log">{log.map((l) => `${l.t.slice(11, 19)}  ${l.m}`).join('\n')}</pre></details></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </AdminLayout>
  );
};

const KIND_HELP: Record<string, string> = {
  topic: 'What you want. Describe it in a sentence or two: the description is what gets matched.',
  seed: 'Example papers you loved. The feed finds papers like them.',
  exclude: 'Topics to push down, even if they match a keyword.',
};

export const InterestsPage: FC<{ s: Settings; interests: Interest[]; flash?: string }> = ({ s, interests, flash }) => (
  <AdminLayout s={s} path="/admin/interests" title="Interests" flash={flash}>
    <p class="muted">Changes apply to the next run. Use <a href="/admin/preview">Preview</a> to see how today's candidates would rank with your current profile.</p>
    {(['topic', 'seed', 'exclude'] as const).map((kind) => (
      <section class="card-box">
        <h2>{kind === 'topic' ? 'Topics' : kind === 'seed' ? 'Seed papers' : 'Exclusions'}</h2>
        <p class="muted small">{KIND_HELP[kind]}</p>
        <div class="interest-list">
          {interests.filter((i) => i.kind === kind).map((i) => (
            <form method="post" action={`/admin/interests/${i.id}`} class="interest-row">
              <input name="label" value={i.label} aria-label="Label" required />
              <textarea name="description" rows={2} aria-label="Description">{i.description}</textarea>
              {kind === 'topic' ? (
                <label class="weight">Priority <input type="range" name="weight" min="0" max="2" step="0.1" value={String(i.weight)} data-out /><output>{i.weight.toFixed(1)}</output></label>
              ) : <input type="hidden" name="weight" value={String(i.weight)} />}
              <div class="row-btns">
                <button class="btn small" name="action" value="save">Save</button>
                <button class="btn ghost small danger" name="action" value="delete" data-confirm="Delete this interest?">Delete</button>
              </div>
            </form>
          ))}
        </div>
        <form method="post" action="/admin/interests" class="interest-row add">
          <input type="hidden" name="kind" value={kind} />
          {kind === 'seed' ? (
            <>
              <input name="arxiv" placeholder="arXiv IDs or links, comma separated (e.g. 2106.09685)" required />
              <button class="btn small">Add seed papers</button>
            </>
          ) : (
            <>
              <input name="label" placeholder={kind === 'topic' ? 'New topic, e.g. Market making' : 'e.g. Medical imaging'} required />
              <textarea name="description" rows={2} placeholder="Describe it in a sentence or two" />
              {kind === 'topic' ? <label class="weight">Priority <input type="range" name="weight" min="0" max="2" step="0.1" value="1" data-out /><output>1.0</output></label> : <input type="hidden" name="weight" value="1" />}
              <button class="btn small">Add</button>
            </>
          )}
        </form>
      </section>
    ))}
  </AdminLayout>
);

const Field: FC<{ label: string; hint?: string; children?: Child }> = ({ label, hint, children }) => (
  <label class="field"><span class="field-label">{label}</span>{children}{hint ? <span class="field-hint">{hint}</span> : null}</label>
);

export const SettingsPage: FC<{ s: Settings; flash?: string }> = ({ s, flash }) => (
  <AdminLayout s={s} path="/admin/settings" title="Settings" flash={flash}>
    <form method="post" action="/admin/settings" class="settings">
      <fieldset class="card-box"><legend>Site</legend>
        <Field label="Title"><input name="siteTitle" value={s.siteTitle} /></Field>
        <Field label="Site URL"><input name="siteUrl" value={s.siteUrl} /></Field>
        <Field label="Tagline (English)"><textarea name="taglineEn" rows={2}>{s.taglineEn}</textarea></Field>
        <Field label="Tagline (Persian)"><textarea name="taglineFa" rows={2} dir="rtl">{s.taglineFa}</textarea></Field>
        <div class="grid-3">
          <Field label="Default display language" hint="Readers can still switch">
            <select name="defaultLang">{([['en', 'English'], ['fa', 'Persian (English where not translated yet)'], ['both', 'Both']] as const).map(([v, l]) => <option value={v} selected={s.defaultLang === v}>{l}</option>)}</select>
          </Field>
          <Field label="Persian summaries" hint="On demand: a فارسی button on each paper generates it once">
            <select name="persianMode">{([['onDemand', 'On demand (button)'], ['always', 'Always, for every paper']] as const).map(([v, l]) => <option value={v} selected={s.persianMode === v}>{l}</option>)}</select>
          </Field>
          <Field label="Persian translations per day (cap)"><input type="number" name="persianDailyCap" min="0" value={String(s.persianDailyCap)} /></Field>
        </div>
      </fieldset>

      <fieldset class="card-box"><legend>Sources</legend>
        <Field label="arXiv categories" hint="One per line or comma separated. Full list: arxiv.org/category_taxonomy"><textarea name="categories" rows={4} class="mono">{s.categories.join(', ')}</textarea></Field>
        <label class="check"><input type="checkbox" name="includeHF" checked={s.includeHF} /> Include Hugging Face Daily Papers (adds popular papers and upvotes)</label>
        <label class="check"><input type="checkbox" name="hfFallback" checked={s.hfFallback} /> On weekdays when arXiv publishes nothing (holidays, delays), build the edition from Hugging Face instead of skipping</label>
        <label class="check"><input type="checkbox" name="skipReplacements" checked={s.skipReplacements} /> Skip updated versions of older papers</label>
        <Field label="Exclude keywords" hint="Papers whose title or abstract contains any of these are dropped."><textarea name="excludeKeywords" rows={2}>{s.excludeKeywords.join(', ')}</textarea></Field>
      </fieldset>

      <fieldset class="card-box"><legend>Ranking</legend>
        <div class="grid-3">
          <Field label="Papers per day"><input type="number" name="dailyCount" min="1" max="30" value={String(s.dailyCount)} /></Field>
          <Field label="Re-rank pool" hint="Top N by similarity sent to DeepSeek"><input type="number" name="rerankPool" min="5" max="80" value={String(s.rerankPool)} /></Field>
          <Field label="Read in full" hint="Top N summarised from the full text"><input type="number" name="deepReadCount" min="0" max="10" value={String(s.deepReadCount)} /></Field>
          <Field label="Relevance vs variety" hint="1 = pure relevance, 0.5 = very varied"><input type="number" name="diversity" step="0.05" min="0.3" max="1" value={String(s.diversity)} /></Field>
          <Field label="Feedback weight" hint="How much 👍/👎 shift the ranking"><input type="number" name="feedbackWeight" step="0.05" min="0" max="0.5" value={String(s.feedbackWeight)} /></Field>
        </div>
      </fieldset>

      <fieldset class="card-box"><legend>Schedule</legend>
        <div class="grid-3">
          <Field label="Timezone" hint="IANA name, e.g. Asia/Tehran or Europe/London"><input name="timezone" value={s.timezone} /></Field>
          <Field label="Hour"><input type="number" name="runHour" min="0" max="23" value={String(s.runHour)} /></Field>
          <Field label="Minute"><input type="number" name="runMinute" min="0" max="59" value={String(s.runMinute)} /></Field>
        </div>
        <p class="muted small">arXiv publishes new papers Sunday–Thursday evenings (US Eastern), so editions appear Monday–Friday. Runs start within 15 minutes of this time.</p>
      </fieldset>

      <fieldset class="card-box"><legend>DeepSeek</legend>
        <div class="grid-3">
          <Field label="Model"><input name="model" value={s.model} class="mono" /></Field>
          <Field label="Temperature"><input type="number" name="temperature" step="0.1" min="0" max="1.5" value={String(s.temperature)} /></Field>
          <Field label="Daily cost cap (USD)"><input type="number" name="maxCostPerDay" step="0.05" min="0" value={String(s.maxCostPerDay)} /></Field>
          <Field label="Price: input, cache hit ($/1M)"><input type="number" name="priceInHit" step="0.001" value={String(s.priceInHit)} /></Field>
          <Field label="Price: input, cache miss ($/1M)"><input type="number" name="priceInMiss" step="0.01" value={String(s.priceInMiss)} /></Field>
          <Field label="Price: output ($/1M)"><input type="number" name="priceOut" step="0.01" value={String(s.priceOut)} /></Field>
          <Field label="Peak-hour multiplier"><input type="number" name="peakMultiplier" step="0.5" value={String(s.peakMultiplier)} /></Field>
          <Field label="Full-text characters"><input type="number" name="deepChars" step="1000" value={String(s.deepChars)} /></Field>
          <Field label="Embedding model"><input name="embedModel" value={s.embedModel} class="mono" /></Field>
        </div>
        <label class="check"><input type="checkbox" name="thinking" checked={s.thinking} /> Thinking mode (slower and costlier; usually not needed for summaries)</label>
      </fieldset>

      <fieldset class="card-box"><legend>Delivery</legend>
        <label class="check"><input type="checkbox" name="emailEnabled" checked={s.emailEnabled} /> Email</label>
        <div class="grid-3">
          <Field label="To"><input name="emailTo" value={s.emailTo} /></Field>
          <Field label="From" hint="Must be on a domain onboarded to Cloudflare Email Sending"><input name="emailFrom" value={s.emailFrom} /></Field>
          <Field label="From name"><input name="emailFromName" value={s.emailFromName} /></Field>
        </div>
        <label class="check"><input type="checkbox" name="telegramEnabled" checked={s.telegramEnabled} /> Telegram</label>
        <div class="grid-3">
          <Field label="Chat ID" hint="Your private chat with the bot: full digest"><input name="telegramChatId" value={s.telegramChatId} /></Field>
          <Field label="Public channel link" hint="Shown in the site footer (optional)"><input name="telegramChannelUrl" value={s.telegramChannelUrl} /></Field>
        </div>
        <label class="check"><input type="checkbox" name="telegramChannelEnabled" checked={s.telegramChannelEnabled} /> Post every day's papers to the public channel (the bot must be a channel admin)</label>
        <div class="grid-3">
          <Field label="Channel ID" hint="@channelname, or -100… numeric ID"><input name="telegramChannelId" value={s.telegramChannelId} placeholder="@yourchannel" /></Field>
        </div>
        <label class="check"><input type="checkbox" name="telegramArticle" checked={s.telegramArticle} /> Publish each edition as a Telegram article (Telegra.ph, opens with Instant View) and lead the channel post with it</label>
        <div class="grid-3">
        </div>
      </fieldset>

      <fieldset class="card-box"><legend>Weekly briefing</legend>
        <label class="check"><input type="checkbox" name="weeklyEnabled" checked={s.weeklyEnabled} /> Write a weekly trends briefing</label>
        <Field label="Day">
          <select name="weeklyDay">{['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => <option value={String(i)} selected={s.weeklyDay === i}>{d}</option>)}</select>
        </Field>
        <label class="check"><input type="checkbox" name="classicsEnabled" checked={s.classicsEnabled} /> Add older, well-cited papers worth revisiting (same day, from OpenAlex)</label>
        <div class="grid-3">
          <Field label="Older papers per week"><input type="number" name="classicsCount" min="0" max="10" value={String(s.classicsCount)} /></Field>
          <Field label="Minimum citations"><input type="number" name="classicsMinCitations" min="0" value={String(s.classicsMinCitations)} /></Field>
          <Field label="Published from year"><input type="number" name="classicsFromYear" min="1990" value={String(s.classicsFromYear)} /></Field>
        </div>
      </fieldset>

      <div class="sticky-save"><button class="btn" type="submit">Save settings</button></div>
    </form>
  </AdminLayout>
);

export const PreviewPage: FC<{ s: Settings; date: string | null; rows: { id: string; title: string; sim: number; topic: string | null }[]; total: number }> = ({ s, date, rows, total }) => (
  <AdminLayout s={s} path="/admin/preview" title="Preview ranking">
    <p class="muted">
      {date ? `Ranks the ${total} candidates from ${date} with your current interests and feedback. No DeepSeek calls, no cost. Final picks also go through DeepSeek re-ranking.`
        : 'No candidates yet. Run the pipeline once first.'}
    </p>
    {rows.length ? (
      <div class="table-wrap"><table class="tbl">
        <thead><tr><th>#</th><th>Paper</th><th>Matched interest</th><th>Similarity</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr><td>{i + 1}</td><td><a href={`https://arxiv.org/abs/${r.id}`} target="_blank">{r.title}</a></td><td>{r.topic ?? '–'}</td>
            <td class="mono"><span class="bar" style={`--w:${Math.max(0, Math.min(1, r.sim)) * 100}%`} />{r.sim.toFixed(3)}</td></tr>
        ))}</tbody>
      </table></div>
    ) : null}
  </AdminLayout>
);
