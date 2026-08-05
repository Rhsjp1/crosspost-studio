// Rediscover GBP account + locations for the existing (connected) row,
// using the stored access token. Retries on 429 with generous backoff so we
// don't burn Google's tiny Business API quota. Writes accountName back.
import fs from "fs";
import path from "path";

const envRaw = fs.readFileSync(path.join(process.cwd(), ".env"), "utf8");
for (const line of envRaw.split("\n")) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*?)"?\s*$/i);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient();

const ACCOUNT_MGMT = "https://mybusinessaccountmanagement.googleapis.com/v1";

async function gbpGet(url, token, attempts = 5) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) return await res.json();
    const body = await res.text().catch(() => "");
    lastErr = `HTTP ${res.status}: ${body.slice(0, 300)}`;
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || i === attempts - 1) throw new Error(lastErr);
    const backoff = 2000 * 2 ** i; // 2s,4s,8s,16s
    console.log(`  retryable ${res.status}, waiting ${backoff}ms (attempt ${i + 1}/${attempts})`);
    await new Promise((r) => setTimeout(r, backoff));
  }
  throw new Error(lastErr);
}

try {
  const row = await db.connection.findFirst({
    where: { platform: "google_business", status: "connected" },
  });
  if (!row) {
    console.log("No connected google_business row.");
    process.exit(1);
  }
  if (!row.accessToken) {
    console.log("Row has no accessToken — reconnect from the app first.");
    process.exit(1);
  }
  console.log(`Row ${row.id} — rediscovering with stored token...`);

  const acctJson = await gbpGet(`${ACCOUNT_MGMT}/accounts`, row.accessToken);
  const accounts = (acctJson.accounts || []).map((a) => ({
    id: a.name.replace("accounts/", ""),
    name: a.accountName || a.name,
    type: a.type,
  }));
  console.log(`Found ${accounts.length} account(s):`, accounts.map((a) => `${a.name}(${a.id})`).join(", "));
  if (accounts.length === 0) {
    console.log("No GBP accounts managed by this Google user.");
    process.exit(2);
  }

  const account = accounts[0];
  const locJson = await gbpGet(
    `${ACCOUNT_MGMT}/accounts/${account.id}/locations?pageSize=100`,
    row.accessToken
  );
  const locations = (locJson.locations || []).map((l) => ({
    name: l.name,
    title: l.title || l.locationName || l.name,
    locationId: l.name.split("/").pop() || l.name,
  }));
  console.log(`Found ${locations.length} location(s):`, locations.map((l) => `${l.title}(${l.locationId})`).join(", "));

  const accountName = JSON.stringify({
    accountId: account.id,
    accountName: account.name,
    locations,
    defaultLocationId: locations[0]?.locationId || null,
    discovered: true,
  });

  await db.connection.update({ where: { id: row.id }, data: { accountName } });
  console.log("\n✓ Wrote accountName to row. defaultLocationId =", locations[0]?.locationId || "(none)");
} catch (e) {
  console.error("\n✗ Rediscovery failed:", e.message);
  console.error("If this is a 429, wait a few minutes for Google's quota to reset and re-run this script.");
  process.exit(1);
} finally {
  await db.$disconnect();
}
