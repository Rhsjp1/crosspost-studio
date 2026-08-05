// scripts/print-connections.ts
import { db } from "@/lib/db";

async function main() {
  const platforms = ["facebook", "linkedin", "google_business"] as const;

  for (const platform of platforms) {
    const conns = await db.connection.findMany({
      where: { platform, status: "connected" },
      orderBy: { updatedAt: "desc" },
    });

    console.log(`\n=== ${platform.toUpperCase()} (${conns.length} connected) ===`);
    for (const c of conns) {
      let meta: any = {};
      try {
        meta = JSON.parse(c.accountName || "{}");
      } catch {
        meta = {};
      }
      console.log(JSON.stringify({
        id: c.id,
        accountId: c.accountId,
        status: c.status,
        meta,
      }, null, 2));
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
