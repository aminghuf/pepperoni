import type { Item } from './types';
import type { Settings } from './settings';
import { escapeHtml as e } from './util';

export function buildRss(s: Settings, items: Item[], lang: 'en' | 'fa'): string {
  const base = s.siteUrl.replace(/\/$/, '');
  const self = `${base}/${lang === 'fa' ? 'rss-fa.xml' : 'rss.xml'}`;
  const entries = items.map((it) => {
    const sm = it.summary;
    const L = sm ? (lang === 'fa' ? sm.fa ?? sm.en : sm.en) : null;
    const desc = L
      ? `<p><b>${lang === 'fa' ? 'خلاصه' : 'TL;DR'}:</b> ${e(L.tldr)}</p><p><b>${lang === 'fa' ? 'چرا مهم است' : 'Why it matters'}:</b> ${e(L.why)}</p><p>${e(L.simple)}</p>`
      : `<p>${e(it.abstract)}</p>`;
    const dir = lang === 'fa' && sm?.fa ? ' dir="rtl"' : '';
    return `<item>
  <title>${e(it.title)}</title>
  <link>${base}/paper/${encodeURIComponent(it.id)}</link>
  <guid isPermaLink="false">${e(`${it.id}-${lang}`)}</guid>
  <pubDate>${new Date(`${it.run_date}T06:00:00Z`).toUTCString()}</pubDate>
  ${it.topic ? `<category>${e(it.topic)}</category>` : ''}
  <description><![CDATA[<div${dir}>${desc}</div><p><a href="https://arxiv.org/abs/${it.id}">arXiv</a></p>]]></description>
</item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${e(s.siteTitle)}${lang === 'fa' ? ' (فارسی)' : ''}</title>
  <link>${base}/</link>
  <atom:link href="${self}" rel="self" type="application/rss+xml" />
  <description>${e(lang === 'fa' ? s.taglineFa : s.taglineEn)}</description>
  <language>${lang === 'fa' ? 'fa' : 'en'}</language>
${entries}
</channel>
</rss>`;
}
