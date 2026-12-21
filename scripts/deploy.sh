#!/usr/bin/env bash
# One-command deploy: creates the D1 database (first time), applies migrations,
# deploys the Worker to feed.aminghuf.com and uploads secrets from .env.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .env ]]; then echo "Missing .env (copy .env.example and fill it in)"; exit 1; fi
set -a; source .env; set +a
for v in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID DEEPSEEK_API_KEY ADMIN_PASSWORD SESSION_SECRET; do
  if [[ -z "${!v:-}" ]]; then echo "Missing $v in .env"; exit 1; fi
done
export WRANGLER_SEND_METRICS=false
W="npx --yes wrangler"
DB=aminghuf-feed

# 1. D1 database (create once, then write its id into wrangler.jsonc)
if grep -q REPLACE_WITH_D1_ID wrangler.jsonc; then
  ID=$($W d1 list --json | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const x=JSON.parse(d).find(x=>x.name==='$DB');process.stdout.write(x?x.uuid:'')})")
  if [[ -z "$ID" ]]; then
    echo "Creating D1 database $DB…"
    $W d1 create "$DB" >/dev/null
    ID=$($W d1 list --json | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const x=JSON.parse(d).find(x=>x.name==='$DB');process.stdout.write(x?x.uuid:'')})")
  fi
  [[ -n "$ID" ]] || { echo "Could not find D1 database id"; exit 1; }
  sed -i.bak "s/REPLACE_WITH_D1_ID/$ID/" wrangler.jsonc && rm -f wrangler.jsonc.bak
  echo "D1 database id: $ID (written to wrangler.jsonc; commit this change)"
fi

# 2. Schema
$W d1 migrations apply "$DB" --remote

# 3. Worker
$W deploy

# 4. Secrets (only the non-empty ones)
node -e '
const keys=["DEEPSEEK_API_KEY","ADMIN_PASSWORD","SESSION_SECRET","TELEGRAM_BOT_TOKEN"];
const out={}; for (const k of keys) if (process.env[k]) out[k]=process.env[k];
require("fs").writeFileSync(".secrets.tmp.json", JSON.stringify(out));'
trap 'rm -f .secrets.tmp.json' EXIT
$W secret bulk .secrets.tmp.json

echo "Done. Open https://feed.aminghuf.com/admin to log in."
