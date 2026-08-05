// scripts/fb-probe-ca.ts
// For each FB connection OUR key owns (ca_...), fetch its details and report
// status, the page it's bound to, and granted scopes — to find one that can
// post to Page 241304666368809 with pages_manage_posts.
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

  const ids = ["ca_Q4mlhvizVR1R","ca_ONzwxwQ9h0w2","ca_ySsgzN42rbBd","ca_VzLBXa2PUXe6","ca_BNkPbXCadwjo","ca_z9qLFInbxyi8"];
  for (const id of ids) {
    const res = await fetch(`${COMPOSIO_BASE}/api/v3/connected_accounts/${id}`, {
      headers: { "x-api-key": apiKey },
    });
    const raw = await res.text();
    let label = `ID ${id}: HTTP ${res.status}`;
    try {
      const d = JSON.parse(raw);
      label += ` | status=${d.status}`;
      if (d.user_metadata) label += ` | meta=${JSON.stringify(d.user_metadata).slice(0,200)}`;
      if (d.scopes) label += ` | scopes=${JSON.stringify(d.scopes).slice(0,200)}`;
      if (d.auth_config) label += ` | authConfig=${d.auth_config}`;
    } catch {}
    console.log(label);
    console.log("   raw:", raw.slice(0, 400));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
