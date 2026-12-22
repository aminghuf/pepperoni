# pepperoni

A daily research feed for **feed.aminghuf.com**: new papers from arXiv and Hugging Face, ranked against a personal interest profile, then summarised and explained simply in **English and Persian** with DeepSeek. Delivered on the website, by email and on Telegram.

Runs entirely on Cloudflare: one Worker (site, admin, scheduler), D1 (database), Workers AI (embeddings) and Email Sending.

## How a daily run works

A cron tick fires every 15 minutes. Once the configured time has passed, each tick advances today's run by as much work as fits, so a failure anywhere just resumes on the next tick.

| Stage | What happens |
|---|---|
| fetch | arXiv RSS for your categories + Hugging Face Daily Papers (upvotes, code links). Skips papers already featured and excluded keywords. |
| embed | Each abstract is embedded (Workers AI, `bge-base-en-v1.5`) and scored against your interests, seed papers, exclusions and 👍/👎 history. |
| rerank | DeepSeek scores the top 40 for relevance, novelty and usefulness; the score is blended with similarity, then MMR keeps the list varied. |
| summarize | Top 10 get a TL;DR, "why it matters to you", a plain-language explanation and a deep dive (problem, method, results, limitations, takeaway, key terms) in EN + FA. The top 3 are read from the full arXiv HTML text, not just the abstract. |
| weekly | On the chosen weekday, a trends briefing across the week's papers. |
| deliver | Email to `feed@aminghuf.com` and Telegram. |

Cost guardrails: DeepSeek JSON mode with prompt caching, a daily cost cap (default $0.50), and costs shown per run in the admin dashboard. A typical day is a few cents.

## Pages

- `/` today's edition · `/day/YYYY-MM-DD` · `/paper/:arxivId` · `/archive` · `/weekly` · `/search`
- `/rss.xml`, `/rss-fa.xml`, `/api/latest.json`, `/sitemap.xml`
- `/admin` dashboard (run now with live progress, run history and logs, setup checks, test email/Telegram) · `/admin/interests` · `/admin/settings` · `/admin/preview` (re-rank yesterday's candidates with your current profile, no cost)

Reader features: EN / فا / both toggle, dark mode, keyboard navigation (`j`/`k`, `o`, `e`), read tracking and "hide read", share links, installable as an app with offline reading. When logged in as admin, every card gets 👍 / 👎 / ★ buttons that train the ranking.

## Setup

1. Fill in `.env` (copy `.env.example`). It is git-ignored.
2. In Cloudflare, onboard `aminghuf.com` to **Email Sending** (Email Service → Email Sending) so the Worker can send from `digest@aminghuf.com`, and make sure `feed@aminghuf.com` receives mail (Email Routing).
3. Deploy:
   ```bash
   npm ci
   npm run deploy
   ```
   This creates the D1 database, applies the schema, deploys to `feed.aminghuf.com` and uploads the secrets.
4. Open `https://feed.aminghuf.com/admin`, review Interests and Settings (timezone and run time), then press **Run now**.
5. Telegram (optional): create a bot with @BotFather, add it as an admin to your channel, put the token in `.env`, redeploy, then set the chat ID (e.g. `@yourchannel`) in Settings → Delivery and enable Telegram.

### Automatic deploys

Every push to `main` that passes the tests is deployed by GitHub Actions: it builds the `Dockerfile` (pinned Node and wrangler) and runs `npm run deploy` inside it. Add these repository secrets under Settings → Secrets and variables → Actions:

- `CLOUDFLARE_API_TOKEN` (required)
- `CLOUDFLARE_ACCOUNT_ID` (optional if the token sees exactly one account)

App secrets such as `DEEPSEEK_API_KEY` are not sent by CI; the values already on the Worker are kept. To change one, run `npm run deploy` locally or edit it in the Cloudflare dashboard.

### Plan note

The Workers **Free** plan allows 10 ms of CPU per invocation, which is too little for parsing ~2,000 abstracts reliably. Use **Workers Paid** ($5/month) and uncomment `limits.cpu_ms` in `wrangler.jsonc`.

## Development

```bash
npm ci
npm test                 # unit tests
npm run db:migrate:local
npm run dev:mock         # full site + pipeline with fake arXiv, embeddings and DeepSeek
```
