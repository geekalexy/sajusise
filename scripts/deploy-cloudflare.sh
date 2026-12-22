#!/usr/bin/env bash
# 사주시세 → Cloudflare Pages Direct Upload (wrangler 4.x)
# 사용: CLOUDFLARE_API_TOKEN="<Pages:Edit 토큰>" CLOUDFLARE_ACCOUNT_ID="<계정ID>" bash scripts/deploy-cloudflare.sh
#   SITE_URL(기본 https://sajusise.pages.dev), PROJECT(기본 sajusise) 로 바꿀 수 있음.
#   로컬에 wrangler 가 설치되어 있으면 WRANGLER=/path/to/wrangler 로 지정하세요.
set -euo pipefail
SITE_URL="${SITE_URL:-https://sajusise.pages.dev}"
PROJECT="${PROJECT:-sajusise}"
cd "$(dirname "$0")/.."
if [ -n "${WRANGLER:-}" ]; then
  WRANGLER_CMD=("$WRANGLER")
else
  WRANGLER_CMD=(npx --yes wrangler@4.176.2)
fi
SITE_URL="$SITE_URL" node scripts/build.mjs
CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" CLOUDFLARE_ACCOUNT_ID="$CLOUDFLARE_ACCOUNT_ID" \
  "${WRANGLER_CMD[@]}" pages deploy public --project-name "$PROJECT" --branch main --commit-dirty=true
