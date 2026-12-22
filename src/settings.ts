import type { Env } from './types';

export interface Settings {
  siteTitle: string;
  taglineEn: string;
  taglineFa: string;
  siteUrl: string;
  // Sources
  categories: string[];
  includeHF: boolean;
  /** Weekdays with no arXiv announcement: build the edition from Hugging Face instead of skipping. */
  hfFallback: boolean;
  skipReplacements: boolean;
  excludeKeywords: string[];
  // Ranking
  dailyCount: number;
  rerankPool: number;
  deepReadCount: number;
  diversity: number; // MMR lambda: 1 = pure relevance, lower = more variety
  feedbackWeight: number;
  // Schedule
  timezone: string;
  runHour: number;
  runMinute: number;
  // LLM
  model: string;
  thinking: boolean;
  temperature: number;
  maxCostPerDay: number;
  priceInHit: number; // USD per 1M tokens, off-peak
  priceInMiss: number;
  priceOut: number;
  peakMultiplier: number;
  embedModel: string;
  deepChars: number;
  // Delivery
  emailEnabled: boolean;
  emailTo: string;
  emailFrom: string;
  emailFromName: string;
  telegramEnabled: boolean;
  telegramChatId: string;
  telegramChannelUrl: string;
  /** Public channel post: every paper of the day, linked to the site. */
  telegramChannelEnabled: boolean;
  telegramChannelId: string;
  /** Publish the edition as a Telegraph article (Instant View) and lead the channel post with it. */
  telegramArticle: boolean;
  // Weekly
  weeklyEnabled: boolean;
  weeklyDay: number; // 0 = Sunday
  classicsEnabled: boolean;
  classicsCount: number;
  classicsMinCitations: number;
  classicsFromYear: number;
  // Display
  defaultLang: 'en' | 'fa' | 'both';
  /** 'onDemand': English only, Persian generated when someone presses the button. */
  persianMode: 'always' | 'onDemand';
  persianDailyCap: number;
  // Internal
  cacheVersion: number;
  /** Transient, set per delivery: a one-line note about this edition (never stored). */
  editionNote?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  siteTitle: 'Daily Research Feed',
  taglineEn: 'New papers in AI, ML, quant finance and cloud infrastructure — ranked, summarized and explained simply, every day.',
  taglineFa: 'تازه‌ترین مقاله‌های هوش مصنوعی، یادگیری ماشین، مالی کمّی و زیرساخت ابری — رتبه‌بندی‌شده، خلاصه‌شده و به زبان ساده، هر روز.',
  siteUrl: 'https://feed.aminghuf.com',
  categories: [
    'cs.AI', 'cs.LG', 'stat.ML', 'cs.CL',
    'q-fin.TR', 'q-fin.CP', 'q-fin.ST', 'q-fin.PM', 'q-fin.RM', 'q-fin.GN', 'q-fin.MF',
    'cs.DC', 'cs.SE', 'cs.CE',
  ],
  includeHF: true,
  hfFallback: true,
  skipReplacements: true,
  excludeKeywords: [],
  dailyCount: 10,
  rerankPool: 40,
  deepReadCount: 3,
  diversity: 0.75,
  feedbackWeight: 0.15,
  timezone: 'UTC',
  runHour: 5,
  runMinute: 30,
  model: 'deepseek-flash',
  thinking: false,
  temperature: 0.3,
  maxCostPerDay: 0.5,
  priceInHit: 0.003,
  priceInMiss: 0.15,
  priceOut: 0.6,
  peakMultiplier: 2,
  embedModel: '@cf/baai/bge-base-en-v1.5',
  deepChars: 20000,
  emailEnabled: true,
  emailTo: 'feed@aminghuf.com',
  emailFrom: 'digest@aminghuf.com',
  emailFromName: 'Daily Research Feed',
  telegramEnabled: false,
  telegramChatId: '',
  telegramChannelUrl: '',
  telegramChannelEnabled: false,
  telegramChannelId: '',
  telegramArticle: true,
  weeklyEnabled: true,
  weeklyDay: 5,
  classicsEnabled: true,
  classicsCount: 3,
  classicsMinCitations: 50,
  classicsFromYear: 2015,
  defaultLang: 'en',
  persianMode: 'onDemand',
  persianDailyCap: 40,
  cacheVersion: 1,
};

let memo: { at: number; value: Settings } | null = null;

export async function getSettings(env: Env, fresh = false): Promise<Settings> {
  if (!fresh && memo && Date.now() - memo.at < 15_000) return memo.value;
  const rows = await env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const s: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const r of rows.results ?? []) {
    if (!(r.key in DEFAULT_SETTINGS)) continue;
    try { s[r.key] = JSON.parse(r.value); } catch { /* ignore bad row */ }
  }
  memo = { at: Date.now(), value: s as unknown as Settings };
  return memo.value;
}

export async function saveSettings(env: Env, patch: Partial<Settings>): Promise<void> {
  const stmts = Object.entries(patch)
    .filter(([k]) => k in DEFAULT_SETTINGS)
    .map(([k, v]) => env.DB.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).bind(k, JSON.stringify(v)));
  if (stmts.length) await env.DB.batch(stmts);
  memo = null;
}

export async function bumpCache(env: Env): Promise<void> {
  const s = await getSettings(env, true);
  await saveSettings(env, { cacheVersion: s.cacheVersion + 1 });
}

/** Coerce a submitted form into typed settings, keeping only known keys. */
export function coerceSettings(form: Record<string, string | string[] | undefined>): Partial<Settings> {
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(DEFAULT_SETTINGS)) {
    if (key === 'cacheVersion') continue;
    const raw = form[key];
    if (typeof def === 'boolean') { out[key] = raw === 'on' || raw === 'true' || raw === '1'; continue; }
    if (raw === undefined) continue;
    const v = Array.isArray(raw) ? raw.join('\n') : raw;
    if (typeof def === 'number') {
      const n = Number(v);
      if (Number.isFinite(n)) out[key] = n;
    } else if (Array.isArray(def)) {
      out[key] = v.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    } else {
      out[key] = v.trim();
    }
  }
  const p = out as Partial<Settings>;
  if (p.dailyCount !== undefined) p.dailyCount = clamp(Math.round(p.dailyCount), 1, 30);
  if (p.rerankPool !== undefined) p.rerankPool = clamp(Math.round(p.rerankPool), 5, 80);
  if (p.deepReadCount !== undefined) p.deepReadCount = clamp(Math.round(p.deepReadCount), 0, 10);
  if (p.diversity !== undefined) p.diversity = clamp(p.diversity, 0.3, 1);
  if (p.runHour !== undefined) p.runHour = clamp(Math.round(p.runHour), 0, 23);
  if (p.runMinute !== undefined) p.runMinute = clamp(Math.round(p.runMinute), 0, 59);
  if (p.weeklyDay !== undefined) p.weeklyDay = clamp(Math.round(p.weeklyDay), 0, 6);
  if (p.classicsCount !== undefined) p.classicsCount = clamp(Math.round(p.classicsCount), 0, 10);
  if (p.classicsMinCitations !== undefined) p.classicsMinCitations = clamp(Math.round(p.classicsMinCitations), 0, 100000);
  if (p.classicsFromYear !== undefined) p.classicsFromYear = clamp(Math.round(p.classicsFromYear), 1990, 2100);
  if (p.temperature !== undefined) p.temperature = clamp(p.temperature, 0, 1.5);
  if (p.defaultLang !== undefined && !['en', 'fa', 'both'].includes(p.defaultLang)) delete p.defaultLang;
  if (p.persianMode !== undefined && !['always', 'onDemand'].includes(p.persianMode)) delete p.persianMode;
  if (p.persianDailyCap !== undefined) p.persianDailyCap = clamp(Math.round(p.persianDailyCap), 0, 1000);
  return p;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export const DEFAULT_INTERESTS: { kind: 'topic' | 'exclude'; label: string; description: string; weight: number }[] = [
  { kind: 'topic', label: 'AI agents & reasoning', weight: 1, description: 'LLM agents, tool use, planning, reasoning models, multi-agent systems, evaluation of agentic AI.' },
  { kind: 'topic', label: 'Core machine learning', weight: 1, description: 'New ML methods, architectures, optimization and training techniques, representation learning, generalization.' },
  { kind: 'topic', label: 'LLM fine-tuning', weight: 1.3, description: 'Fine-tuning and adapting large language models: LoRA and parameter-efficient fine-tuning, instruction tuning, RLHF, DPO, distillation, domain adaptation, synthetic data for training.' },
  { kind: 'topic', label: 'ML for finance', weight: 1.5, description: 'Fine-tuning and applying machine learning models on financial data: financial LLMs, financial NLP, time-series foundation models for markets, forecasting returns and volatility, alternative data.' },
  { kind: 'topic', label: 'Quant trading', weight: 1.5, description: 'Quantitative trading: alpha signals, market microstructure, order book modeling, optimal execution, portfolio optimization, reinforcement learning for trading, backtesting and risk.' },
  { kind: 'topic', label: 'Fintech', weight: 1.2, description: 'Fintech systems and products: payments, credit scoring, fraud detection, digital banking, DeFi and crypto markets, regulatory technology.' },
  { kind: 'topic', label: 'Kubernetes & cloud-native', weight: 1.2, description: 'Kubernetes, container orchestration, cluster scheduling, autoscaling, serverless platforms, cloud-native infrastructure, DevOps and reliability engineering.' },
  { kind: 'topic', label: 'ML systems & serving', weight: 1, description: 'Systems for machine learning: LLM inference and serving efficiency, GPU scheduling, distributed training, MLOps pipelines, deploying models on Kubernetes.' },
];
