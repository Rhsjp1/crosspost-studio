// scripts/set-fb-token.ts
// Store a PAGE-access token in the FB connection row's accountName JSON.
// Usage: FB_TOKEN=EAAB... npx tsx scripts/set-fb-token.ts
// Preserves existing pageId / alias / isDefault.
import { db } from "@/lib/db";

async function main() {
  const token = process.env.FB_TOKEN;
  if (!token) {
    console.error("Set FB_TOKEN env var to the PAGE-access token");
    process.exit(1);
  }
  const conn = await db.connection.findFirst({
    where: { platform: "facebook", status: "connected" },
    orderBy: { updatedAt: "desc" },
  });
  if (!conn) {
    console.error("No connected FB row found");
    process.exit(1);
  }
  let meta: any = {};
  try { meta = JSON.parse(conn.accountName || "{}"); } catch { meta = {}; }
  meta.accessToken = token;
  meta.pageId = meta.pageId || "241304666368809";
  meta.alias = meta.alias || "main";
  meta.isDefault = meta.isDefault ?? true;
  await db.connection.update({
    where: { id: conn.id },
    data: { accountName: JSON.stringify(meta) },
  });
  console.log(`Stored PAGE-access token on FB row ${conn.id} (pageId ${meta.pageId}). Token length: ${token.length}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
