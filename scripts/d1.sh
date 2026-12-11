#!/usr/bin/env bash
# Runs SQL against the remote D1 database and prints JSON rows: scripts/d1.sh "SELECT ..."
set -euo pipefail
WRANGLER_HIDE_BANNER=true npx wrangler d1 execute weather-predictions --remote --json --command "$1" 2>/dev/null | python3 -c '
import json,sys
d=json.load(sys.stdin)
for r in d[0]["results"]: print(json.dumps(r))
'
