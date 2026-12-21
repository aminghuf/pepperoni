import type { Child, FC } from 'hono/jsx';
import { raw } from 'hono/html';
import type { Settings } from '../settings';

const FONTS = 'https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700&family=Inter:wght@400;500;600&family=Vazirmatn:wght@400;500;700&family=JetBrains+Mono:wght@400;500&display=swap';

// Runs before paint so the saved language/theme never flashes.
const BOOT = `(function(){try{var d=document.documentElement;var l=localStorage.getItem('lang');if(l)d.dataset.lang=l;var t=localStorage.getItem('theme');if(t)d.dataset.theme=t;}catch(e){}})();`;

export interface PageProps {
  s: Settings;
  title?: string;
  description?: string;
  path: string;
  admin?: boolean;
  children?: Child;
  ogImage?: string;
}

export const Layout: FC<PageProps> = ({ s, title, description, path, admin, children, ogImage }) => {
  const fullTitle = title ? `${title} · ${s.siteTitle}` : s.siteTitle;
  const desc = description ?? s.taglineEn;
  const url = s.siteUrl.replace(/\/$/, '') + path;
  return (
    <html lang="en" data-lang={s.defaultLang} data-theme="auto">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{fullTitle}</title>
        <meta name="description" content={desc} />
        <link rel="canonical" href={url} />
        <meta property="og:title" content={fullTitle} />
        <meta property="og:description" content={desc} />
        <meta property="og:url" content={url} />
        <meta property="og:type" content="website" />
        {ogImage ? <meta property="og:image" content={ogImage} /> : null}
        <meta name="twitter:card" content={ogImage ? 'summary_large_image' : 'summary'} />
        <meta name="theme-color" content="#faf7f2" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#121212" media="(prefers-color-scheme: dark)" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="alternate" type="application/rss+xml" title={`${s.siteTitle} (English)`} href="/rss.xml" />
        <link rel="alternate" type="application/rss+xml" title={`${s.siteTitle} (فارسی)`} href="/rss-fa.xml" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
        <link rel="stylesheet" href={FONTS} />
        <link rel="stylesheet" href="/styles.css?v=6" />
        <script>{raw(BOOT)}</script>
      </head>
      <body class={admin ? 'is-admin' : ''}>
        <a class="skip" href="#main">Skip to content</a>
        <header class="masthead">
          <div class="wrap masthead-row">
            <a class="brand" href="/">
              <span class="brand-mark" aria-hidden="true">◆</span>
              <span class="brand-name">{s.siteTitle}</span>
            </a>
            <nav class="nav" aria-label="Main">
              <a href="/" aria-current={path === '/' ? 'page' : undefined}>Today</a>
              <a href="/archive" aria-current={path.startsWith('/archive') ? 'page' : undefined}>Archive</a>
              <a href="/weekly" aria-current={path.startsWith('/weekly') ? 'page' : undefined}>Weekly</a>
              <a href="/search" aria-current={path.startsWith('/search') ? 'page' : undefined}>Search</a>
              {admin ? <a href="/admin" class="nav-admin">Admin</a> : null}
            </nav>
            <div class="controls">
              <div class="seg" role="group" aria-label="Language">
                <button type="button" data-set-lang="en" title="English">EN</button>
                <button type="button" data-set-lang="fa" title="فارسی">فا</button>
                <button type="button" data-set-lang="both" title="Both languages">EN+فا</button>
              </div>
              <button type="button" class="icon-btn" data-toggle-theme title="Toggle dark mode" aria-label="Toggle dark mode">◐</button>
            </div>
          </div>
        </header>
        <main id="main">{children}</main>
        <footer class="footer">
          <div class="wrap footer-row">
            <div>
              <strong>{s.siteTitle}</strong>
              <p class="muted">Papers from arXiv and Hugging Face, ranked against a personal interest profile and explained with DeepSeek. Summaries can contain mistakes: check the paper before relying on a number.</p>
            </div>
            <div class="footer-links">
              <a href="/rss.xml">RSS (EN)</a>
              <a href="/rss-fa.xml">RSS (فا)</a>
              {s.telegramChannelUrl ? <a href={s.telegramChannelUrl}>Telegram</a> : null}
              <a href="/api/latest.json">JSON</a>
              <span class="kbd-hint muted">Keys: <kbd>j</kbd>/<kbd>k</kbd> move · <kbd>o</kbd> open · <kbd>e</kbd> explain</span>
            </div>
          </div>
        </footer>
        <script src="/app.js?v=6" defer></script>
      </body>
    </html>
  );
};

/** A block shown in English, Persian or both, following the reader's choice. */
export const Bi: FC<{ en: string; fa?: string | null; tag?: 'p' | 'div' | 'span' | 'h2' | 'h3'; class?: string }> = ({ en, fa, tag = 'p', class: cls }) => {
  const T = tag as unknown as FC<Record<string, unknown>>;
  // No Persian yet: show the English in every language mode.
  if (!fa) return <T class={`l-en l-only ${cls ?? ''}`} lang="en">{en}</T>;
  return (
    <>
      <T class={`l-en ${cls ?? ''}`} lang="en">{en}</T>
      <T class={`l-fa ${cls ?? ''}`} lang="fa" dir="rtl">{fa}</T>
    </>
  );
};

export const Paragraphs: FC<{ text: string }> = ({ text }) => (
  <>{text.split(/\n\s*\n/).filter(Boolean).map((p) => <p>{p}</p>)}</>
);
