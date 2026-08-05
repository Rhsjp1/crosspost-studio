#!/usr/bin/env python3
"""RHS CrossPost — connection metadata sanity report.

Reads all facebook / linkedin / google_business Connection rows via the
authenticated /api/connections endpoint and prints the parsed accountName
fields so we can see exactly what wiring is in place (and what's blocking).

Usage:
  CROSSPOST_API_TOKEN=rhs_xp_xxx python3 conn_report.py
"""
import json
import os
import sys
import urllib.request

BASE = "https://crosspost-studio-azure.vercel.app"
TOKEN = os.environ.get("CROSSPOST_API_TOKEN")
if not TOKEN:
    print("ERROR: set CROSSPOST_API_TOKEN in env", file=sys.stderr)
    sys.exit(1)

req = urllib.request.Request(
    f"{BASE}/api/connections",
    headers={"Authorization": f"Bearer {TOKEN}"},
)
try:
    data = json.load(urllib.request.urlopen(req, timeout=30))
except Exception as e:
    print("FETCH ERROR:", e)
    sys.exit(1)

if not isinstance(data, list):
    print("Unexpected payload:", str(data)[:300])
    sys.exit(1)

WANT = {"facebook", "linkedin", "google_business"}
rows = [c for c in data if c.get("platform") in WANT]
print(f"\n=== RHS Connection Metadata Report  ({len(rows)} rows) ===\n")

for c in rows:
    plat = c.get("platform")
    status = c.get("status")
    acct = c.get("accountId")
    raw = c.get("accountName")
    try:
        meta = json.loads(raw) if isinstance(raw, str) else (raw or {})
    except Exception:
        meta = {"_parse_error": raw}

    print(f"[{plat}]  status={status}")
    print(f"   accountId(col): {acct}")

    fields = ["alias", "isDefault", "pageId", "authorUrn",
              "accountId", "locationId", "discovered"]
    for f in fields:
        if f in meta:
            print(f"   accountName.{f}: {meta[f]}")

    # platform-specific blocker flags
    if plat == "google_business":
        if not (meta.get("accountId") and meta.get("locationId")):
            print("   ⚠ BLOCKER: missing accountId/locationId in accountName -> GBP not_connected")
        if not meta.get("accessToken"):
            print("   ⚠ BLOCKER: missing accessToken -> GBP re-auth required")
    if plat == "facebook":
        if not meta.get("pageId"):
            print("   ⚠ WARN: no pageId in accountName -> FB post may land wrong/missing")
    if plat == "linkedin":
        if not meta.get("authorUrn"):
            print("   ⚠ NOTE: no cached authorUrn -> Composio lookup each call (unverified landing)")
    print()

print("=== end ===")
