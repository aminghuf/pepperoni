import type { Env, Item } from '../types';
import type { Settings } from '../settings';
import type { WeeklyContent } from '../prompts';
import { escapeHtml as e, fmtDate, shortAuthors } from '../util';

export function buildEmail(s: Settings, date: string, items: Item[], weekly: WeeklyContent | null): { subject: string; html: string; text: string } {
  const url = s.siteUrl.replace(/\/$/, '');
  const subject = `${s.siteTitle} — ${fmtDate(date)}${weekly ? ' (+ weekly briefing)' : ''}`;
  const fa = 'direction:rtl;text-align:right;font-family:Vazirmatn,Tahoma,Arial,sans-serif;';
  const p = 'margin:0 0 10px;line-height:1.6;';

  const weeklyHtml = weekly ? `
    <tr><td style="padding:20px 24px;background:#fff7ed;border-radius:10px;">
      <div style="font:600 12px/1 Arial;letter-spacing:.08em;text-transform:uppercase;color:#c2410c;">Weekly briefing</div>
      <h2 style="margin:8px 0 10px;font:600 20px/1.3 Georgia,serif;color:#1c1917;">${e(weekly.en.title)}</h2>
      ${weekly.en.body.split(/\n\s*\n/).map((x) => `<p style="${p}color:#292524;">${e(x)}</p>`).join('')}
      ${weekly.fa ? `<div style="${fa}margin-top:14px;">
        <h3 style="margin:0 0 8px;font-size:17px;color:#1c1917;">${e(weekly.fa.title)}</h3>
        ${weekly.fa.body.split(/\n\s*\n/).map((x) => `<p style="${p}color:#292524;">${e(x)}</p>`).join('')}
      </div>` : ''}
    </td></tr><tr><td style="height:16px"></td></tr>` : '';

  const card = (it: Item) => {
    const sm = it.summary;
    const link = `${url}/paper/${encodeURIComponent(it.id)}`;
    return `
    <tr><td style="padding:18px 24px;border:1px solid #e7e5e4;border-radius:10px;background:#ffffff;">
      <div style="font:600 12px/1.4 Arial;color:#78716c;">${it.kind === 'classic' ? `${it.year ?? ''} · ${(it.citations ?? 0).toLocaleString('en')} citations` : `#${it.rank}`}${it.topic ? ` · ${e(it.topic)}` : ''}${sm ? ` · ${sm.read_minutes} min read` : ''}</div>
      <h3 style="margin:6px 0 4px;font:600 18px/1.35 Georgia,serif;"><a href="${link}" style="color:#1c1917;text-decoration:none;">${e(it.title)}</a></h3>
      <div style="font:13px/1.4 Arial;color:#78716c;margin-bottom:10px;">${e(shortAuthors(it.authors))}</div>
      ${sm ? `
        <p style="${p}font:15px/1.6 Arial;color:#1c1917;"><b>TL;DR</b> ${e(sm.en.tldr)}</p>
        <p style="${p}font:14px/1.6 Arial;color:#0f766e;"><b>Why it matters:</b> ${e(sm.en.why)}</p>
        <p style="${p}font:14px/1.6 Arial;color:#44403c;">${e(sm.en.simple)}</p>
        ${sm.fa ? `<div style="${fa}border-top:1px dashed #e7e5e4;padding-top:10px;margin-top:6px;">
          <p style="${p}font-size:15px;color:#1c1917;"><b>خلاصه:</b> ${e(sm.fa.tldr)}</p>
          <p style="${p}font-size:14px;color:#0f766e;"><b>چرا مهم است:</b> ${e(sm.fa.why)}</p>
          <p style="${p}font-size:14px;color:#44403c;">${e(sm.fa.simple)}</p>
        </div>` : ''}` : `<p style="${p}font:14px/1.6 Arial;color:#44403c;">${e(it.abstract.slice(0, 600))}…</p>`}
      <div style="font:13px Arial;margin-top:8px;">
        <a href="${link}" style="color:#c2410c;">Read on the feed</a> &nbsp;·&nbsp;
        <a href="https://arxiv.org/abs/${e(it.id)}" style="color:#c2410c;">arXiv</a> &nbsp;·&nbsp;
        <a href="https://arxiv.org/pdf/${e(it.id)}" style="color:#c2410c;">PDF</a>
        ${it.code_url ? `&nbsp;·&nbsp;<a href="${e(it.code_url)}" style="color:#c2410c;">Code</a>` : ''}
      </div>
    </td></tr><tr><td style="height:12px"></td></tr>`;
  };
  const daily = items.filter((i) => i.kind !== 'classic');
  const classics = items.filter((i) => i.kind === 'classic');
  const cards = daily.map(card).join('') + (classics.length
    ? `<tr><td style="padding:14px 4px 8px;font:600 18px Georgia,serif;color:#1c1917;">Worth revisiting <span style="font:13px Arial;color:#78716c;">older, well-cited papers in your areas</span></td></tr>${classics.map(card).join('')}`
    : '');

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;background:#f5f5f4;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f4;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;">
  <tr><td style="padding:0 4px 18px;">
    <div style="font:600 13px Arial;letter-spacing:.1em;text-transform:uppercase;color:#c2410c;">${e(s.siteTitle)}</div>
    <div style="font:600 26px/1.25 Georgia,serif;color:#1c1917;margin-top:6px;">${e(fmtDate(date))}</div>
    <div style="font:14px Arial;color:#78716c;margin-top:4px;">${items.filter((i) => i.kind !== 'classic').length} papers picked for you · <a href="${url}/day/${date}" style="color:#c2410c;">open in browser</a></div>
    ${s.editionNote ? `<div style="font:13px Arial;color:#92400e;background:#fffbeb;border-radius:8px;padding:8px 10px;margin-top:10px;">${e(s.editionNote)}</div>` : ''}
  </td></tr>
  ${weeklyHtml}${cards}
  <tr><td style="font:12px Arial;color:#a8a29e;padding:12px 4px;">Generated with DeepSeek from arXiv and Hugging Face papers. Summaries can contain mistakes: check the paper before relying on a number.</td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    `${s.siteTitle} — ${fmtDate(date)}`, '',
    ...(weekly ? [`WEEKLY: ${weekly.en.title}`, weekly.en.body, ''] : []),
    ...items.map((it) => `#${it.rank} ${it.title}\n${it.summary ? it.summary.en.tldr : it.abstract.slice(0, 300)}\n${url}/paper/${it.id}\n`),
  ].join('\n');
  return { subject, html, text };
}

export async function sendEmailDigest(env: Env, s: Settings, date: string, items: Item[], weekly: WeeklyContent | null): Promise<void> {
  if (!env.EMAIL) throw new Error('The EMAIL (send_email) binding is not configured');
  const { subject, html, text } = buildEmail(s, date, items, weekly);
  await env.EMAIL.send({
    to: s.emailTo,
    from: { email: s.emailFrom, name: s.emailFromName },
    subject,
    html,
    text,
  });
}
