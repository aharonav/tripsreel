#!/usr/bin/env bash
# Deploy the web app without ever serving a half-built site.
#   1. typecheck  2. build into .next-build  3. swap it in atomically  4. restart  5. health check
# A failing step stops here with the CURRENT site still running untouched.
set -euo pipefail
cd "$(dirname "$0")/../apps/web"
npx tsc --noEmit -p .
rm -rf .next-build
NEXT_DIST_DIR=.next-build npx next build
rm -rf .next-old
[ -d .next ] && mv .next .next-old
mv .next-build .next
sudo systemctl restart tripreel-web
for i in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3000/ || true)
  if [ "$code" = 200 ]; then echo "deployed — site healthy"; rm -rf .next-old; exit 0; fi
  sleep 1
done
echo "new build unhealthy (last status $code) — rolling back" >&2
rm -rf .next && mv .next-old .next && sudo systemctl restart tripreel-web
exit 1
