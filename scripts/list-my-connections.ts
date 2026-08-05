// scripts/list-my-connections.ts
// List the connected accounts that OUR Composio API key actually owns.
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

  // List connected accounts for this key. Composio v3 paginates; try common params.
  const url = `${COMPOSIO_BASE}/api/v3/connected_accounts?pageSize=50`;
  const res = await fetch(url, { headers: { "x-api-key": apiKey } });
  const raw = await res.text();
  console.log("HTTP", res.status);
  try {
    const data = JSON.parse(raw);
    const items = data.items || data.connectedAccounts || data.data || data || [];
    const arr = Array.isArray(items) ? items : [];
    console.log(`total connected accounts visible to this key: ${arr.length}`);
    for (const c of arr) {
      const plat = c.toolkit?.slug || c.appName || c.platform || c.integrationName || "?";
      console.log(`- ${plat}: ${c.id} (status ${c.status || "?"})`);
    }
  } catch {
    console.log("RAW:", raw.slice(0, 1500));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
