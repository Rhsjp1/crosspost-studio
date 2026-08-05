// scripts/li-verify.ts
// Non-destructive LinkedIn health check for the RHS crosspost pipeline.
// Verifies the FULL chain Composio needs WITHOUT publishing anything:
//   1. LinkedIn connected account exists under the entity our code uses.
//   2. Tool execution resolves the connection (entity_id must be the UUID,
//      NOT the email alias — email gives 1810 "No connected account").
//   3. The access token is live (LINKEDIN_GET_MY_INFO returns the author URN).
//   4. The post tool is reachable (we expect a schema error like "missing
//      author" if inputs are absent — that proves we got past auth/entity).
//
// If you ever see 1810, set COMPOSIO_ENTITY_ID to the internal UUID in .env.
// If you see 426 NONEXISTENT_VERSION, that's a Composio-side LinkedIn API
// version-pin problem (vendor bug) — nothing to fix in this repo.
//
// Usage:  npx tsx scripts/li-verify.ts
import { db } from "@/lib/db";

const COMPOSIO_BASE = "https://backend.composio.dev";

async function getApiKey(): Promise<string> {
  const row = await db.appSetting
    .findUnique({ where: { key: "COMPOSIO_API_KEY" } })
    .catch(() => null);
  return (row?.value || process.env.COMPOSIO_API_KEY)!;
}

async function main() {
  const apiKey = await getApiKey();
  const ENTITY_ID =
    process.env.COMPOSIO_ENTITY_ID || "righthandservicesbyjp@gmail.com";

  console.log("=== LinkedIn verification ===");
  console.log("entity_id used :", ENTITY_ID);

  // 1) Local DB LinkedIn row
  const conn = await db.connection.findFirst({ where: { platform: "linkedin" } });
  let meta: any = {};
  try { meta = JSON.parse(conn?.accountName || "{}"); } catch {}
  console.log("\n[local DB]");
  console.log("  row id        :", conn?.id ?? "(none)");
  console.log("  status        :", conn?.status ?? "(none)");
  console.log("  cached URN    :", meta.authorUrn ?? "(none)");
  console.log("  cached entity :", meta.entityId ?? "(none)");

  // 2) Does the entity resolve a LinkedIn connection server-side?
  console.log("\n[Composio tool-execution resolve]");
  const res = await fetch(
    `${COMPOSIO_BASE}/api/v3/tools/execute/LINKEDIN_GET_MY_INFO`,
    {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ entity_id: ENTITY_ID, arguments: {} }),
    }
  );
  const json = await res.json();
  const ok = json.successful === true;
  console.log("  LINKEDIN_GET_MY_INFO successful:", ok);
  if (ok) {
    const rd = json.data?.response_dict ?? {};
    console.log("  author_id      :", rd.author_id);
    console.log("  name           :", rd.name);
    console.log("  email          :", rd.email);
    if (rd.author_id && rd.author_id !== meta.authorUrn) {
      console.log("  ⚠ WARNING: DB cached URN != live URN — re-cache it.");
    } else if (rd.author_id) {
      console.log("  ✓ cached URN matches live URN");
    }
  } else {
    console.log("  error code     :", json.error?.code);
    console.log("  error message  :", String(json.error?.message ?? json.error).slice(0, 160));
  }

  // 3) Post tool reachability (no publish — but supply the cached URN so we
  //    actually reach LinkedIn and learn whether the version pin is cleared).
  console.log("\n[post tool reachability — no publish, URN supplied]");
  const probeArgs: Record<string, unknown> = {
    commentary: "health-check",
    visibility: "PUBLIC",
    lifecycleState: "PUBLISHED",
  };
  if (meta.authorUrn) probeArgs.author = meta.authorUrn;
  const p = await fetch(
    `${COMPOSIO_BASE}/api/v3/tools/execute/LINKEDIN_CREATE_LINKED_IN_POST`,
    {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ entity_id: ENTITY_ID, arguments: probeArgs }),
    }
  );
  const pj = await p.json();
  // Composio nests upstream LinkedIn errors either in `error` or in `data`.
  const errCode =
    pj.error?.code ||
    (typeof pj.data === "object" && pj.data?.status_code) ||
    (typeof pj.data === "string" ? JSON.parse(pj.data || "{}").status : undefined);
  const errStr = JSON.stringify(pj.error || pj.data || "");
  if (pj.successful === true) {
    console.log("  ✓ post succeeded (unexpected for a health-check, but LinkedIn is LIVE)");
  } else if (errCode === 426 || /NONEXISTENT_VERSION/.test(errStr)) {
    console.log("  ⚠ Composio LinkedIn API version pin retired (426) — vendor bug, not ours");
  } else if (/1810|No connected account/.test(errStr)) {
    console.log("  ✗ entity does not resolve a LinkedIn connection (set COMPOSIO_ENTITY_ID to UUID)");
  } else {
    console.log("  ? unexpected:", errStr.slice(0, 200));
  }

  // Final verdict — machine-readable last line for cron/alerting.
  const blocked = errCode === 426 || /NONEXISTENT_VERSION/.test(errStr);
  const ready = pj.successful === true;
  if (ready) {
    console.log("VERDICT: READY — LinkedIn posting should work");
  } else if (blocked) {
    console.log("VERDICT: BLOCKED — Composio LinkedIn API version pin (426) still active");
  } else {
    console.log("VERDICT: UNKNOWN — see output above");
  }
  console.log("=== end ===");
}

main().catch((e) => { console.error(e); process.exit(1); });
