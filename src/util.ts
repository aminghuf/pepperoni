/** YYYY-MM-DD and local clock in a timezone. */
export function localParts(date: Date, timeZone: string): { date: string; hour: number; minute: number; weekday: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  });
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) p[part.type] = part.value;
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), weekday: weekdays.indexOf(p.weekday) };
}

export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isYmd(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

export function isArxivId(s: string): boolean {
  return /^\d{4}\.\d{4,5}$/.test(s) || /^[a-z-]+(\.[A-Z]{2})?\/\d{7}$/.test(s);
}

export function parseJSON<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

export function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

const ACCENTS: Record<string, string> = { '"': '\u0308', "'": '\u0301', '`': '\u0300', '^': '\u0302', '~': '\u0303', '=': '\u0304', '.': '\u0307', c: '\u0327', v: '\u030C', u: '\u0306', H: '\u030B' };

/** Turn LaTeX accents arXiv sometimes leaves in names ("Isma\\\"el", {\\'e}) into real letters. */
export function delatex(s: string): string {
  return s
    .replace(/\{?\\([`'^"~=.]|[cvuH](?=[\s{]))\s*\{?\s*([A-Za-z]|\\i)\s*\}?\}?/g, (_, acc: string, ch: string) =>
      ((ch === '\\i' ? 'i' : ch) + ACCENTS[acc]).normalize('NFC'))
    .replace(/\{\\ss\}|\\ss\b/g, 'ß').replace(/\{\\o\}|\\o\b/g, 'ø').replace(/\{\\O\}/g, 'Ø').replace(/\{\\aa\}/g, 'å').replace(/\{\\ae\}/g, 'æ')
    .replace(/\{([^{}\\]*)\}/g, '$1');
}

export function squash(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function hueFor(label: string): number {
  let h = 0;
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function shortAuthors(authors: string[], n = 3): string {
  if (authors.length <= n) return authors.join(', ');
  return `${authors.slice(0, n).join(', ')} et al.`;
}

export function fmtDate(ymd: string, locale = 'en'): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  if (locale === 'fa') return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'full', timeZone: 'UTC' }).format(d);
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Run tasks with a concurrency limit. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}
