#!/usr/bin/env bash
# Prints collector status from the deployed worker. Needs ADMIN_TOKEN in the environment.
set -euo pipefail
URL="${WP_URL:-https://weather-predictions.reloru.workers.dev}"
curl -s -m 60 -H "Authorization: Bearer ${ADMIN_TOKEN:?set ADMIN_TOKEN}" "$URL/api/health" | python3 -c '
import json,sys
d=json.load(sys.stdin)
for c in d["collectors"]:
    age = round((d["now"]-c["last_ok_ms"])/1000) if c["last_ok_ms"] else None
    err = (c["last_error"] or "").split("\n")[0][:200]
    print("%-20s ok %ss ago  %s  %s" % (c["name"], age, err, (c["stats"] or "")[:160]))
print(d["counts"])
print(json.dumps(d["stream"])[:1200])
'
