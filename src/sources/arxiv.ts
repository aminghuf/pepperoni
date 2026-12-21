import type { Candidate } from '../types';
import { decodeEntities, delatex, squash } from '../util';

const UA = 'feed.aminghuf.com research digest (Cloudflare Worker)';

/** arXiv's API often answers 429 to shared cloud IPs; back off and retry a few times. */
async function arxivApi(url: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.ok) return res.text();
    if (res.status !== 429 && res.status < 500) throw new Error(`arXiv API ${res.status}`);
    if (attempt >= 3) throw new Error(`arXiv API ${res.status} after retries`);
    await new Promise((r) => setTimeout(r, 4000 * 2 ** attempt));
  }
}

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? m[1] : null;
}

/** Parse arXiv's RSS 2.0 listing (rss.arxiv.org). */
export function parseArxivRss(xml: string): Candidate[] {
  const out: Candidate[] = [];
  const items = xml.split('<item>').slice(1);
  for (const raw of items) {
    const block = raw.split('</item>')[0];
    const link = tag(block, 'link') ?? '';
    const guid = tag(block, 'guid') ?? '';
    const idMatch = (link + ' ' + guid).match(/(\d{4}\.\d{4,5})(v\d+)?/) ?? (link + ' ' + guid).match(/([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?/);
    if (!idMatch) continue;
    const id = idMatch[1];
    const title = squash(decodeEntities(tag(block, 'title') ?? ''));
    let desc = decodeEntities(tag(block, 'description') ?? '');
    const absIdx = desc.indexOf('Abstract:');
    if (absIdx >= 0) desc = desc.slice(absIdx + 'Abstract:'.length);
    const abstract = squash(desc.replace(/<[^>]+>/g, ' '));
    const creators = decodeEntities(tag(block, 'dc:creator') ?? '');
    const authors = creators.split(/,\s*|\s+and\s+/).map((x) => delatex(squash(x))).filter(Boolean);
    const categories = [...block.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/g)].map((m) => squash(decodeEntities(m[1])));
    const announce = squash(tag(block, 'arxiv:announce_type') ?? (desc.match(/Announce Type:\s*([\w-]+)/)?.[1] ?? 'new'));
    if (!title || !abstract) continue;
    out.push({ id, title, abstract, authors, categories, announce_type: announce });
  }
  return out;
}

export async function fetchArxivListing(categories: string[]): Promise<Candidate[]> {
  if (!categories.length) return [];
  const url = `https://rss.arxiv.org/rss/${categories.map(encodeURIComponent).join('+')}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`arXiv RSS ${res.status}`);
  const xml = await res.text();
  // De-duplicate (a paper can appear once per listed category).
  const seen = new Map<string, Candidate>();
  for (const c of parseArxivRss(xml)) if (!seen.has(c.id)) seen.set(c.id, c);
  return [...seen.values()];
}

/** Parse an arXiv API (Atom) response, used to look up seed papers. */
export function parseArxivAtom(xml: string): Candidate[] {
  return xml.split('<entry>').slice(1).map((raw) => {
    const block = raw.split('</entry>')[0];
    const id = (tag(block, 'id') ?? '').match(/abs\/(.+?)(v\d+)?$/)?.[1] ?? '';
    const authors = [...block.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => delatex(squash(decodeEntities(m[1]))));
    const categories = [...block.matchAll(/<category[^>]*term="([^"]+)"/g)].map((m) => m[1]);
    return {
      id,
      title: squash(decodeEntities(tag(block, 'title') ?? '')),
      abstract: squash(decodeEntities(tag(block, 'summary') ?? '')),
      authors,
      categories,
    };
  }).filter((c) => c.id && c.title);
}

/**
 * Papers submitted in a time window (UTC), via the arXiv API. Used to build an
 * edition for a past day, since the RSS feed only shows the latest announcement.
 */
export async function fetchArxivByWindow(categories: string[], fromUtc: Date, toUtc: Date, max = 1500): Promise<Candidate[]> {
  const stamp = (d: Date) => d.toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const cats = categories.map((c) => `cat:${c}`).join(' OR ');
  const q = `(${cats}) AND submittedDate:[${stamp(fromUtc)} TO ${stamp(toUtc)}]`;
  const seen = new Map<string, Candidate>();
  for (let start = 0; start < max; start += 500) {
    const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q)}&sortBy=submittedDate&sortOrder=descending&start=${start}&max_results=500`;
    const page = parseArxivAtom(await arxivApi(url));
    for (const c of page) if (!seen.has(c.id)) seen.set(c.id, { ...c, announce_type: 'new' });
    if (page.length < 500) break;
    await new Promise((r) => setTimeout(r, 3000)); // arXiv asks for 3 s between API calls
  }
  return [...seen.values()];
}

export async function lookupArxiv(ids: string[]): Promise<Candidate[]> {
  if (!ids.length) return [];
  const url = `https://export.arxiv.org/api/query?id_list=${ids.map(encodeURIComponent).join(',')}&max_results=${ids.length}`;
  return parseArxivAtom(await arxivApi(url));
}

export interface FullText {
  text: string;
  figure: string | null;
}

/** Extract readable text and the first figure from an arXiv HTML (LaTeXML) page. */
export function extractArxivHtml(html: string, pageUrl: string, maxChars: number): FullText {
  // arXiv's image paths already include the versioned folder ("2612.31031v1/x1.png"),
  // so resolve them against the page URL as served, not a guessed directory.
  let base = pageUrl;
  const baseTag = html.match(/<base\s+href="([^"]+)"/i)?.[1];
  if (baseTag) base = new URL(baseTag, pageUrl).toString();

  // First real figure image: skip inline data: icons and SVGs (Telegram cannot show them).
  let figure: string | null = null;
  for (const m of html.matchAll(/<figure[^>]*>([\s\S]*?)<\/figure>/gi)) {
    const src = m[1].match(/<img[^>]+src="([^"]+)"/i)?.[1];
    if (!src || src.startsWith('data:') || /\.svg(\?|$)/i.test(src)) continue;
    try { figure = new URL(src, base).toString(); break; } catch { /* try the next one */ }
  }

  let body = html;
  const article = html.match(/<article[\s\S]*<\/article>/i);
  if (article) body = article[0];
  body = body
    .replace(/<(script|style|nav|header|footer|math|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<section[^>]*class="[^"]*ltx_bibliography[\s\S]*?<\/section>/gi, ' ')
    .replace(/<\/(p|h\d|li|div|section|figcaption)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(body).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return { text: text.slice(0, maxChars), figure };
}

export async function fetchArxivFullText(id: string, maxChars: number): Promise<FullText | null> {
  const res = await fetch(`https://arxiv.org/html/${id}`, {
    headers: { 'User-Agent': UA },
    redirect: 'follow',
  });
  if (!res.ok) return null;
  const html = await res.text();
  if (!html.includes('ltx_')) return null; // not a LaTeXML render
  return extractArxivHtml(html, res.url || `https://arxiv.org/html/${id}/`, maxChars);
}
