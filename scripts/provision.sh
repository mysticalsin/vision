#!/usr/bin/env bash
# Creates the Cloudflare resources Vision needs. Idempotent: anything that already exists is left alone.
# Needs `wrangler login` (or CLOUDFLARE_API_TOKEN). Run from the repository root: scripts/provision.sh
# Secrets are NOT handled here; see docs/deploy-cloudflare.md.
set -euo pipefail
cd "$(dirname "$0")/../apps/api"
W="npx wrangler"

exists() { grep -q "$1" <<<"$2"; }

echo "== D1 (EU jurisdiction)"
if exists '│ vision ' "$($W d1 list 2>&1)"; then echo "D1 vision exists"; else $W d1 create vision --jurisdiction eu; fi

echo "== R2 (EU jurisdiction)"
if exists 'vision-media' "$($W r2 bucket list --jurisdiction eu 2>&1)"; then echo "R2 vision-media exists"; else
  $W r2 bucket create vision-media --jurisdiction eu
fi
$W r2 bucket cors set vision-media --jurisdiction eu --file r2-cors.json --force

echo "== Vectorize (1024 dimensions, cosine) + videoId metadata index"
if exists 'vision-chunks' "$($W vectorize list 2>&1)"; then echo "index vision-chunks exists"; else
  $W vectorize create vision-chunks --dimensions 1024 --metric cosine
fi
if exists 'videoId' "$($W vectorize list-metadata-index vision-chunks 2>&1)"; then echo "metadata index videoId exists"; else
  $W vectorize create-metadata-index vision-chunks --property-name videoId --type string
fi

echo "Done. Put the D1 database_id from 'wrangler d1 list' into apps/api/wrangler.jsonc, then: npm run deploy"
