#!/usr/bin/env bash
# Restart `wrangler dev` on a brand-new local D1 (API tests expect a fresh database). Local only.
set -euo pipefail
cd "$(dirname "$0")/.."
pkill -f "wrangler dev --local --port 8788" 2>/dev/null || true
sleep 1
rm -rf .wrangler/state
npx wrangler d1 migrations apply recipes --local >/dev/null
nohup npx wrangler dev --local --port 8788 > /tmp/recipes-dev.log 2>&1 &
for i in $(seq 1 60); do curl -sf -o /dev/null http://127.0.0.1:8788/robots.txt && { echo "wrangler dev up on :8788 (fresh local D1)"; exit 0; }; sleep 1; done
cat /tmp/recipes-dev.log; exit 1
