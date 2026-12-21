import type { Summary, LangSummary } from './types';

export const PROMPT_VERSION = 'v1';

export function profileText(topics: { label: string; description: string; weight: number }[], seeds: string[], excludes: string[]): string {
  const lines = topics
    .sort((a, b) => b.weight - a.weight)
    .map((t) => `- ${t.label}${t.weight >= 1.3 ? ' (high priority)' : ''}: ${t.description}`);
  if (seeds.length) lines.push(`- Papers the reader loved (find more like these): ${seeds.join('; ')}`);
  if (excludes.length) lines.push(`- NOT interested in: ${excludes.join('; ')}`);
  return lines.join('\n');
}

// ---------- Re-ranking ----------

export function rerankSystem(profile: string): string {
  return `You are the research curator for one reader. Each day you pick the papers most worth their time.

READER'S INTERESTS:
${profile}

For every paper, give a score from 0 to 10 for how valuable it is to THIS reader today:
- relevance to the interests above (most important),
- novelty and significance (a new idea, strong results, or a useful tool or dataset),
- practical usefulness for someone who builds ML, fintech, trading and cloud systems.
Penalise incremental work, narrow applications outside the interests, and papers that only match a keyword.
Give a reason of at most 18 words, addressed to the reader ("you").

Reply in JSON only, in this format:
{"scores": [{"id": "2412.01234", "score": 7.5, "reason": "..."}]}`;
}

export function rerankUser(papers: { id: string; title: string; abstract: string }[]): string {
  return papers.map((p) => `[${p.id}] ${p.title}\n${p.abstract.slice(0, 700)}`).join('\n\n');
}

export function mockRerank(papers: { id: string }[]): { scores: { id: string; score: number; reason: string }[] } {
  return { scores: papers.map((p, i) => ({ id: p.id, score: Math.max(1, 9 - (i % 9)), reason: 'Mock reason: closely matches your interests.' })) };
}

// ---------- Summaries ----------

const SUMMARY_SCHEMA = `{
  "en": {
    "tldr": "One sentence (max 30 words): what the paper does and the headline result.",
    "why": "1-2 sentences on why it matters to this reader specifically.",
    "simple": "Plain-language explanation for a smart non-specialist, 80-130 words. Use an everyday analogy if it helps. No jargon without explaining it.",
    "problem": "The problem being solved, 1-2 sentences.",
    "method": "How it works, 2-4 sentences.",
    "results": "Key results with the most important numbers, 1-3 sentences.",
    "limitations": "Main limitations or open questions, 1-2 sentences. Be honest.",
    "takeaway": "One practical takeaway: how the reader could use this idea."
  },
  "fa": { "tldr": "...", "why": "...", "simple": "...", "problem": "...", "method": "...", "results": "...", "limitations": "...", "takeaway": "..." },
  "tags": ["2-4 short topic tags in English"],
  "glossary": [{"term": "a technical term from the paper", "en": "short definition", "fa": "تعریف کوتاه"}],
  "difficulty": 2,
  "read_minutes": 12
}`;

export function summarySystem(profile: string): string {
  return `You explain new research papers to one reader, clearly and accurately.

READER'S INTERESTS:
${profile}

Rules:
- Base everything on the paper text you are given. Never invent numbers, datasets or claims. If a detail is missing, say less rather than guess.
- "en" is in clear English. "fa" carries the same content in fluent, natural Persian (فارسی روان), not a word-for-word translation. In Persian, keep established technical terms in English in parentheses the first time, e.g. «تنظیم دقیق (fine-tuning)».
- "glossary": up to 4 terms a non-specialist would not know.
- "difficulty": 1 = accessible, 2 = needs ML background, 3 = specialist.
- "read_minutes": estimated time to read the full paper.

Reply in JSON only, with exactly this structure:
${SUMMARY_SCHEMA}`;
}

export function summaryUser(p: { id: string; title: string; authors: string[]; abstract: string; fullText?: string | null; reason?: string | null }): string {
  let s = `arXiv: ${p.id}\nTitle: ${p.title}\nAuthors: ${p.authors.slice(0, 8).join(', ')}\n\nAbstract:\n${p.abstract}`;
  if (p.reason) s += `\n\nCurator note on why this was picked: ${p.reason}`;
  if (p.fullText) s += `\n\nFull text (truncated):\n${p.fullText}`;
  return s;
}

function blankLang(): LangSummary {
  return { tldr: '', why: '', simple: '', problem: '', method: '', results: '', limitations: '', takeaway: '' };
}

/** Validate and normalise a model answer into a Summary. Throws if unusable. */
export function normalizeSummary(raw: unknown): Summary {
  const r = (raw ?? {}) as Record<string, unknown>;
  const lang = (x: unknown): LangSummary => {
    const o = (x ?? {}) as Record<string, unknown>;
    const out = blankLang();
    for (const k of Object.keys(out) as (keyof LangSummary)[]) out[k] = typeof o[k] === 'string' ? (o[k] as string).trim() : '';
    return out;
  };
  const en = lang(r.en);
  const fa = lang(r.fa);
  if (!en.tldr || !en.simple) throw new Error('Summary is missing the English TL;DR or explanation');
  if (!fa.tldr) throw new Error('Summary is missing the Persian TL;DR');
  const tags = Array.isArray(r.tags) ? (r.tags as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 4) : [];
  const glossary = Array.isArray(r.glossary)
    ? (r.glossary as Record<string, unknown>[])
      .filter((g) => g && typeof g.term === 'string')
      .slice(0, 4)
      .map((g) => ({ term: String(g.term), en: String(g.en ?? ''), fa: String(g.fa ?? '') }))
    : [];
  const difficulty = Math.min(3, Math.max(1, Math.round(Number(r.difficulty) || 2)));
  const read_minutes = Math.min(120, Math.max(1, Math.round(Number(r.read_minutes) || 10)));
  return { en, fa, tags, glossary, difficulty, read_minutes };
}

export function mockSummary(title: string): Summary {
  const en: LangSummary = {
    tldr: `This paper (${title.slice(0, 60)}) proposes a new method and reports clear gains over strong baselines.`,
    why: 'It touches one of your core interests and offers a technique you could try in your own pipeline.',
    simple: 'Imagine teaching a new employee by showing them a handful of good examples instead of a thick manual. The authors do something similar for a machine-learning model: they give it a small, carefully chosen set of examples and a clever training trick, and it learns the task faster and makes fewer mistakes than models trained the usual way.',
    problem: 'Existing approaches are expensive and brittle when data shifts.',
    method: 'The authors combine a lightweight adapter with a selection step that keeps only the most informative training examples.',
    results: 'Mock results: around 12% better than the strongest baseline on three benchmarks.',
    limitations: 'Tested on a limited set of datasets; real-world robustness is unclear.',
    takeaway: 'Try the selection step before fine-tuning on your own financial dataset.',
  };
  const fa: LangSummary = {
    tldr: 'این مقاله روشی تازه پیشنهاد می‌کند و نسبت به روش‌های قوی پیشین بهبود روشنی گزارش می‌دهد.',
    why: 'به یکی از علاقه‌های اصلی شما مربوط است و تکنیکی ارائه می‌دهد که می‌توانید در پروژهٔ خودتان امتحان کنید.',
    simple: 'فرض کنید به جای دادن یک دفترچهٔ قطور به کارمند تازه‌کار، چند نمونهٔ خوب به او نشان دهید. نویسندگان کاری شبیه این با مدل یادگیری ماشین انجام می‌دهند: مجموعهٔ کوچکی از نمونه‌های منتخب و یک ترفند آموزشی هوشمندانه، تا مدل سریع‌تر یاد بگیرد و خطای کمتری داشته باشد.',
    problem: 'روش‌های موجود پرهزینه‌اند و با تغییر داده‌ها شکننده می‌شوند.',
    method: 'نویسندگان یک آداپتور سبک (adapter) را با مرحلهٔ انتخاب داده ترکیب می‌کنند.',
    results: 'نتایج آزمایشی: حدود ۱۲٪ بهتر از قوی‌ترین روش پایه در سه معیار.',
    limitations: 'روی تعداد محدودی مجموعه‌داده آزموده شده است.',
    takeaway: 'پیش از تنظیم دقیق (fine-tuning) روی دادهٔ مالی خودتان، مرحلهٔ انتخاب داده را امتحان کنید.',
  };
  return {
    en, fa,
    tags: ['fine-tuning', 'efficiency'],
    glossary: [{ term: 'Adapter', en: 'A small trainable module added to a frozen model.', fa: 'ماژول کوچک قابل‌آموزش که به مدل ثابت اضافه می‌شود.' }],
    difficulty: 2,
    read_minutes: 12,
  };
}

// ---------- Weekly trends ----------

export interface WeeklyContent {
  en: { title: string; body: string; themes: { name: string; summary: string; paper_ids: string[] }[] };
  fa: { title: string; body: string; themes: { name: string; summary: string; paper_ids: string[] }[] };
}

export function weeklySystem(profile: string): string {
  return `You write a short weekly research briefing for one reader.

READER'S INTERESTS:
${profile}

From the papers featured this week, identify 2-4 themes or trends, explain what is moving and why it matters to the reader, and point to the papers that show it.
"body" is 120-200 words in plain prose (paragraphs separated by blank lines). Persian ("fa") must be fluent and natural, with the same content.

Reply in JSON only:
{"en": {"title": "...", "body": "...", "themes": [{"name": "...", "summary": "1-2 sentences", "paper_ids": ["2412.01234"]}]},
 "fa": {"title": "...", "body": "...", "themes": [{"name": "...", "summary": "...", "paper_ids": ["2412.01234"]}]}}`;
}

export function weeklyUser(items: { id: string; title: string; tldr: string; tags: string[] }[]): string {
  return items.map((i) => `[${i.id}] ${i.title}\nTL;DR: ${i.tldr}\nTags: ${i.tags.join(', ')}`).join('\n\n');
}

export function mockWeekly(ids: string[]): WeeklyContent {
  const themes = [{ name: 'Efficient fine-tuning', summary: 'Several papers cut the cost of adapting large models.', paper_ids: ids.slice(0, 2) }];
  return {
    en: { title: 'This week: cheaper adaptation, smarter agents', body: 'Mock weekly briefing. Fine-tuning is getting cheaper.\n\nAgents are getting better at using tools.', themes },
    fa: { title: 'این هفته: تطبیق ارزان‌تر، عامل‌های هوشمندتر', body: 'گزارش هفتگی آزمایشی. تنظیم دقیق ارزان‌تر می‌شود.\n\nعامل‌ها در استفاده از ابزارها بهتر می‌شوند.', themes: [{ name: 'تنظیم دقیق کارآمد', summary: 'چند مقاله هزینهٔ تطبیق مدل‌های بزرگ را کاهش می‌دهند.', paper_ids: ids.slice(0, 2) }] },
  };
}
