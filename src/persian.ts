import type { Env, Summary } from './types';
import type { Settings } from './settings';
import { bumpCache } from './settings';
import { chatJSON, type Usage } from './llm';
import {
  applySummaryTranslation, applyWeeklyTranslation, mockTranslation, translateSummarySystem, translateSummaryUser,
  translateWeeklySystem, type WeeklyContent,
} from './prompts';
import { localParts, parseJSON } from './util';

export class PersianError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 429 | 502) { super(message); }
}

/** Count today's on-demand translations against the daily cap (abuse guard: the button is public). */
async function takeQuota(env: Env, s: Settings): Promise<void> {
  const today = localParts(new Date(), 'UTC').date;
  const row = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'persianCounter'`).first<{ value: string }>();
  const c = parseJSON<{ date: string; n: number }>(row?.value, { date: today, n: 0 });
  const n = c.date === today ? c.n : 0;
  if (n >= s.persianDailyCap) throw new PersianError('Daily limit for Persian translations reached; try again tomorrow.', 429);
  await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('persianCounter', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .bind(JSON.stringify({ date: today, n: n + 1 })).run();
}

async function chargeRun(env: Env, runDate: string, u: Usage) {
  await env.DB.prepare(
    `UPDATE runs SET cost_usd = cost_usd + ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ?, tokens_cached = tokens_cached + ? WHERE run_date = ?`,
  ).bind(u.cost, u.tokensIn, u.tokensOut, u.tokensCached, runDate).run();
}

/** Add the Persian version to one paper's summary (once; later calls are free). */
export async function persianForItem(env: Env, s: Settings, id: string): Promise<void> {
  const row = await env.DB.prepare(`SELECT run_date, status, summary FROM items WHERE id = ?`).bind(id).first<{ run_date: string; status: string; summary: string | null }>();
  if (!row || row.status !== 'ready') throw new PersianError('Paper not found', 404);
  const sm = parseJSON<Summary | null>(row.summary, null);
  if (!sm) throw new PersianError('This paper has no summary to translate', 400);
  if (sm.fa?.tldr) return;
  await takeQuota(env, s);
  let data: unknown;
  let usage: Usage;
  try {
    ({ data, usage } = await chatJSON<unknown>(env, { ...s, temperature: 0.2 }, {
      system: translateSummarySystem(), user: translateSummaryUser(sm), maxTokens: 3000, mock: () => mockTranslation(sm),
    }));
  } catch (e) {
    throw new PersianError(`Translation failed: ${(e as Error).message}`, 502);
  }
  const next = applySummaryTranslation(sm, data);
  await env.DB.prepare(`UPDATE items SET summary = ? WHERE id = ?`).bind(JSON.stringify(next), id).run();
  await chargeRun(env, row.run_date, usage);
  await bumpCache(env);
}

/** Add the Persian version to a weekly briefing. */
export async function persianForWeekly(env: Env, s: Settings, date: string): Promise<WeeklyContent> {
  const row = await env.DB.prepare(`SELECT content FROM weekly WHERE week_end = ?`).bind(date).first<{ content: string }>();
  const w = parseJSON<WeeklyContent | null>(row?.content, null);
  if (!w) throw new PersianError('Briefing not found', 404);
  if (w.fa?.body) return w;
  await takeQuota(env, s);
  let data: unknown;
  let usage: Usage;
  try {
    ({ data, usage } = await chatJSON<unknown>(env, { ...s, temperature: 0.2 }, {
      system: translateWeeklySystem(), user: JSON.stringify(w.en), maxTokens: 3000,
      mock: () => ({ title: 'گزارش هفتگی آزمایشی', body: 'متن آزمایشی.', themes: w.en.themes.map(() => ({ name: 'موضوع', summary: 'خلاصه' })) }),
    }));
  } catch (e) {
    throw new PersianError(`Translation failed: ${(e as Error).message}`, 502);
  }
  const next = applyWeeklyTranslation(w, data);
  await env.DB.prepare(`UPDATE weekly SET content = ? WHERE week_end = ?`).bind(JSON.stringify(next), date).run();
  await chargeRun(env, date, usage);
  await bumpCache(env);
  return next;
}
