// scripts/fb-scopes.ts
// Inspect what scopes/permissions the FB connection actually has in Composio.
import { db } from "@/lib/db";

const COMPOSIO_BASE = "https://backend.composio.dev";

async function getComposioApiKey(): Promise<string | null> {
  try {
    const row = await db.appSetting.findUnique({ where: { key: "COMPOSIO_API_KEY" } });
    return row?.value || process.env.COMPOSIO_API_KEY || null;
  } catch {
    return process.env.COMPOSIO_API_KEY || null;
  }
}

async function main() {
  const apiKey = await getComposioApiKey();
  if (!apiKey) { console.error("no Composio key"); process.exit(1); }

  const conn = await db.connection.findFirst({
    where: { platform: "facebook", status: "connected" },
    orderBy: { updatedAt: "desc" },
  });
  if (!conn) { console.error("no FB connection"); process.exit(1); }
  console.log("DB accountId:", conn.accountId);

  // Composio v3: get connected account details (includes granted scopes).
  const res = await fetch(
    `${COMPOSIO_BASE}/api/v3/connected_accounts/${conn.accountId}`,
    { headers: { "x-api-key": apiKey } }
  );
  const raw = await res.text();
  console.log("HTTP", res.status);
  console.log("RAW:", raw);
}

main().catch((e) => { console.error(e); process.exit(1); });
