import type { Env, Item } from '../types';
import type { Settings } from '../settings';
import type { WeeklyContent } from '../prompts';
import { escapeHtml as e, fmtDate } from '../util';

const LIMIT = 3900;

/** Build Telegram HTML messages, split under the 4096-character limit. */
export function buildTelegram(s: Settings, date: string, items: Item[], weekly: WeeklyContent | null): string[] {
  const url = s.siteUrl.replace(/\/$/, '');
  const blocks: string[] = [];
  blocks.push(`📚 <b>${e(s.siteTitle)}</b>\n${e(fmtDate(date))} · ${items.length} papers\n<a href="${url}/day/${date}">Open today's feed</a>${s.editionNote ? `\n<i>${e(s.editionNote)}</i>` : ''}`);
  if (weekly) {
    blocks.push(`🗞 <b>Weekly: ${e(weekly.en.title)}</b>\n${e(weekly.en.body.slice(0, 900))}${weekly.fa ? `\n\n‏<b>${e(weekly.fa.title)}</b>\n‏${e(weekly.fa.body.slice(0, 900))}` : ''}`);
  }
  const ordered = [...items.filter((i) => i.kind !== 'classic'), ...items.filter((i) => i.kind === 'classic')];
  let classicHeader = false;
  for (const it of ordered) {
    const sm = it.summary;
    if (it.kind === 'classic' && !classicHeader) { blocks.push('📜 <b>Worth revisiting</b> · older, well-cited papers'); classicHeader = true; }
    const lines = [`<b>${it.kind === 'classic' ? `${it.year} · ${(it.citations ?? 0).toLocaleString('en')} citations` : `${it.rank}.`} ${e(it.title)}</b>`];
    if (it.topic) lines.push(`<i>${e(it.topic)}</i>`);
    if (sm) {
      lines.push(sm.fa ? `🇬🇧 ${e(sm.en.tldr)}` : e(sm.en.tldr));
      if (sm.fa) lines.push(`‏🇮🇷 ${e(sm.fa.tldr)}`);
      lines.push(`💡 ${e(sm.en.why)}`);
    } else {
      lines.push(e(it.abstract.slice(0, 300)) + '…');
    }
    lines.push(`<a href="${url}/paper/${encodeURIComponent(it.id)}">Explained</a> · <a href="https://arxiv.org/abs/${e(it.id)}">arXiv</a>${it.code_url ? ` · <a href="${e(it.code_url)}">Code</a>` : ''}`);
    blocks.push(lines.join('\n'));
  }
  const messages: string[] = [];
  let cur = '';
  for (const b of blocks) {
    const piece = b.length > LIMIT ? b.slice(0, LIMIT) : b;
    if (cur && cur.length + piece.length + 2 > LIMIT) { messages.push(cur); cur = ''; }
    cur = cur ? `${cur}\n\n${piece}` : piece;
  }
  if (cur) messages.push(cur);
  return messages;
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

/**
 * The public channel post: a compact index of every paper picked that day, each
 * title linking to its explained page, plus the older papers and the weekly briefing.
 */
export function buildTelegramChannel(s: Settings, date: string, items: Item[], weekly: WeeklyContent | null, articleUrl?: string | null): string[] {
  const url = s.siteUrl.replace(/\/$/, '');
  const daily = items.filter((i) => i.kind !== 'classic');
  const classics = items.filter((i) => i.kind === 'classic');
  const line = (it: Item, label: string) => {
    const tldr = it.summary ? `\n${e(clip(it.summary.en.tldr, 170))}` : '';
    return `<b>${label}</b> <a href="${url}/paper/${encodeURIComponent(it.id)}">${e(it.title)}</a>${it.topic ? ` · <i>${e(it.topic)}</i>` : ''}${tldr}`;
  };
  if (articleUrl) {
    // Article-led post: the Instant View article carries the explanations; the post is a clean index.
    const title = (it: Item, label: string) => `${label} <a href="${url}/paper/${encodeURIComponent(it.id)}">${e(it.title)}</a>`;
    const blocks = [
      `📚 <b>${e(s.siteTitle)}</b> · ${e(fmtDate(date))}\n<a href="${articleUrl}">📖 Read today's article</a> · ${daily.length} papers, explained simply${s.editionNote ? `\n<i>${e(s.editionNote)}</i>` : ''}`,
      daily.map((it, i) => title(it, `${i + 1}.`)).join('\n'),
      ...(classics.length ? [`📜 <b>Worth revisiting</b>\n${classics.map((it) => title(it, `${it.year ?? ''}`)).join('\n')}`] : []),
      ...(weekly ? [`🗞 <b>Weekly briefing:</b> <a href="${url}/weekly/${date}">${e(weekly.en.title)}</a>`] : []),
      `🌐 <a href="${url}/day/${date}">Full edition</a> · <a href="${url}/rss.xml">RSS</a> · فارسی: دکمهٔ «نسخهٔ فارسی» روی هر مقاله`,
    ];
    return pack(blocks);
  }
  const blocks: string[] = [
    `📚 <b>${e(s.siteTitle)}</b> · ${e(fmtDate(date))}\n${daily.length} papers picked today · <a href="${url}/day/${date}">read the full edition</a>${s.editionNote ? `\n<i>${e(s.editionNote)}</i>` : ''}`,
    ...daily.map((it, i) => line(it, `${i + 1}.`)),
  ];
  if (classics.length) {
    blocks.push('📜 <b>Worth revisiting</b>');
    blocks.push(...classics.map((it) => line(it, `${it.year ?? ''}`)));
  }
  if (weekly) blocks.push(`🗞 <b>Weekly briefing:</b> <a href="${url}/weekly/${date}">${e(weekly.en.title)}</a>`);
  blocks.push(`🌐 <a href="${url}">${url.replace(/^https?:\/\//, '')}</a> · <a href="${url}/rss.xml">RSS</a> · فارسی: دکمهٔ «نسخهٔ فارسی» روی هر مقاله`);
  return pack(blocks);
}

function pack(blocks: string[]): string[] {
  const messages: string[] = [];
  let cur = '';
  for (const b of blocks) {
    if (cur && cur.length + b.length + 2 > LIMIT) { messages.push(cur); cur = ''; }
    cur = cur ? `${cur}\n\n${b}` : b;
  }
  if (cur) messages.push(cur);
  return messages;
}

export async function sendTelegramChannel(env: Env, s: Settings, date: string, items: Item[], weekly: WeeklyContent | null, articleUrl?: string | null): Promise<void> {
  if (!s.telegramChannelId) throw new Error('Telegram channel ID is not set in settings');
  const msgs = buildTelegramChannel(s, date, items, weekly, articleUrl);
  // The first message previews the article, which gives readers Telegram's "Instant View" button.
  for (const [k, m] of msgs.entries()) await sendTelegramMessage(env, s.telegramChannelId, m, k === 0 && articleUrl ? articleUrl : undefined);
}

export async function sendTelegramMessage(env: Env, chatId: string, text: string, previewUrl?: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN secret is not set');
  if (!chatId) throw new Error('Telegram chat ID is not set in settings');
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId, text, parse_mode: 'HTML',
      link_preview_options: previewUrl ? { url: previewUrl, prefer_large_media: true } : { is_disabled: true },
    }),
  });
  if (!res.ok) throw new Error(`Telegram ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export async function sendTelegramDigest(env: Env, s: Settings, date: string, items: Item[], weekly: WeeklyContent | null): Promise<void> {
  for (const m of buildTelegram(s, date, items, weekly)) await sendTelegramMessage(env, s.telegramChatId, m);
}
