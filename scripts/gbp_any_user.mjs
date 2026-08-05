import fs from "fs";
import path from "path";

const envRaw = fs.readFileSync(path.join(process.cwd(), ".env"), "utf8");
for (const line of envRaw.split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*?)"?\s*$/i);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient();

try {
  // Any platform containing 'google' (case-insensitive), any userId
  const googleish = await db.connection.findMany({
    where: { platform: { contains: "google" } },
    orderBy: { updatedAt: "desc" },
  });
  console.log("platform contains 'google' (any userId):", googleish.length);
  for (const r of googleish) {
    let meta = {};
    try { meta = JSON.parse(r.accountName || "{}"); } catch {}
    console.log("  id=%s | platform=%s | status=%s | userId=%s | acctId=%s",
      r.id, r.platform, r.status, r.userId, meta.accountId || "?");
  }

  // Distinct userIds that own ANY connection
  const all = await db.connection.findMany({ select: { userId: true, platform: true } });
  const byUser = {};
  for (const r of all) {
    byUser[r.userId] = byUser[r.userId] || new Set();
    byUser[r.userId].add(r.platform);
  }
  console.log("\nDistinct userIds with connections:");
  for (const [u, set] of Object.entries(byUser)) {
    console.log("  %s -> %s", u, [...set].join(", "));
  }

  // gbp history events
  const hist = await db.historyEvent.findMany({
    where: { action: { contains: "gbp" } },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { action: true, createdAt: true, details: true },
  });
  console.log("\ngbp* history events:", hist.length);
  for (const h of hist) console.log("  %s | %s | %s", h.createdAt.toISOString(), h.action, h.details?.slice(0, 120));
} catch (e) {
  console.error("ERR", e.message);
  process.exit(1);
} finally {
  await db.$disconnect();
}
