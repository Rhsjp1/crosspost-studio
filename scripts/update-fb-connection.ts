// scripts/update-fb-connection.ts
import { db } from "@/lib/db";

async function main() {
  const NEW_ID = process.env.NEW_FB_ID || null;
  const PAGE_ID = "241304666368809";  // Right Hand Services By JP

  // Find the single Facebook connection row
  const conn = await db.connection.findFirst({
    where: { platform: "facebook" },
  });

  if (!conn) {
    console.error("No FB connection row found for platform=facebook");
    process.exit(1);
  }

  let meta: any = {};
  try {
    meta = JSON.parse(conn.accountName || "{}");
  } catch {
    meta = {};
  }

  meta.pageId = PAGE_ID;
  meta.alias = meta.alias || "main";
  meta.isDefault = meta.isDefault ?? true;

  await db.connection.update({
    where: { id: conn.id },
    data: {
      accountId: NEW_ID || conn.accountId,
      accountName: JSON.stringify(meta),
    },
  });

  console.log(
    "Updated FB connection row",
    conn.id,
    "to accountId",
    NEW_ID || conn.accountId,
    "pageId",
    PAGE_ID
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
