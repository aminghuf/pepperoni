#!/usr/bin/env bash
# One-command deploy: creates the D1 database (first time), applies migrations,
# deploys the Worker to feed.aminghuf.com and uploads secrets from .env.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .env ]]; then set -a; source .env; set +a; fi
# In a Claude Code cloud session the token can live in the network proxy instead of .env:
# wrangler then sends a placeholder and the proxy replaces it with the real token.
: "${CLOUDFLARE_API_TOKEN:=proxy-injected}"
export CLOUDFLARE_API_TOKEN
if [[ -z "${CLOUDFLARE_ACCOUNT_ID:-}" ]]; then
  CLOUDFLARE_ACCOUNT_ID=$(curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" https://api.cloudflare.com/client/v4/accounts \
    | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const r=JSON.parse(d).result||[];if(r.length!==1){console.error('Set CLOUDFLARE_ACCOUNT_ID: token sees '+r.length+' accounts');process.exit(1)}process.stdout.write(r[0].id)})")
fi
export CLOUDFLARE_ACCOUNT_ID
export WRANGLER_SEND_METRICS=false
W="npx --yes wrangler"
DB=aminghuf-feed

# 1. D1 database (create once, then write its id into wrangler.jsonc)
if grep -q REPLACE_WITH_D1_ID wrangler.jsonc; then
  ID=$($W d1 list --json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const x=JSON.parse(d.slice(d.indexOf('['))).find(x=>x.name==='$DB');process.stdout.write(x?x.uuid:'')})")
  if [[ -z "$ID" ]]; then
    echo "Creating D1 database $DB…"
    $W d1 create "$DB" >/dev/null
    ID=$($W d1 list --json 2>/dev/null | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const x=JSON.parse(d.slice(d.indexOf('['))).find(x=>x.name==='$DB');process.stdout.write(x?x.uuid:'')})")
  fi
  [[ -n "$ID" ]] || { echo "Could not find D1 database id"; exit 1; }
  sed -i.bak "s/REPLACE_WITH_D1_ID/$ID/" wrangler.jsonc && rm -f wrangler.jsonc.bak
  echo "D1 database id: $ID (written to wrangler.jsonc; commit this change)"
fi

# 2. Schema
$W d1 migrations apply "$DB" --remote

# 3. Worker (static files are bundled into the code)
node scripts/build-assets.mjs
$W deploy

# 4. Secrets (only the non-empty ones; others can be set in the dashboard:
#    Workers & Pages → aminghuf-feed → Settings → Variables and Secrets)
node -e '
const keys=["DEEPSEEK_API_KEY","ADMIN_PASSWORD","SESSION_SECRET","TELEGRAM_BOT_TOKEN","OPENALEX_API_KEY"];
const out={}; for (const k of keys) if (process.env[k]) out[k]=process.env[k];
require("fs").writeFileSync(".secrets.tmp.json", JSON.stringify(out));'
trap 'rm -f .secrets.tmp.json' EXIT
if [[ "$(cat .secrets.tmp.json)" != "{}" ]]; then $W secret bulk .secrets.tmp.json; fi

echo "Done. Open https://feed.aminghuf.com/admin to log in."
