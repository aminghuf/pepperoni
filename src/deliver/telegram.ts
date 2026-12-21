import type { Env, Item } from '../types';
import type { Settings } from '../settings';
import type { WeeklyContent } from '../prompts';
import { escapeHtml as e, fmtDate } from '../util';

const LIMIT = 3900;

/** Build Telegram HTML messages, split under the 4096-character limit. */
export function buildTelegram(s: Settings, date: string, items: Item[], weekly: WeeklyContent | null): string[] {
  const url = s.siteUrl.replace(/\/$/, '');
  const blocks: string[] = [];
  blocks.push(`📚 <b>${e(s.siteTitle)}</b>\n${e(fmtDate(date))} · ${items.length} papers\n<a href="${url}/day/${date}">Open today's feed</a>`);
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

export async function sendTelegramMessage(env: Env, chatId: string, text: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN secret is not set');
  if (!chatId) throw new Error('Telegram chat ID is not set in settings');
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }),
  });
  if (!res.ok) throw new Error(`Telegram ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export async function sendTelegramDigest(env: Env, s: Settings, date: string, items: Item[], weekly: WeeklyContent | null): Promise<void> {
  for (const m of buildTelegram(s, date, items, weekly)) await sendTelegramMessage(env, s.telegramChatId, m);
}
