#!/usr/bin/env node
// Path B discovery step: uses the already-refreshed stored access token to
// call Google's account/location discovery (the call the OAuth callback makes),
// then writes the canonical accountName JSON blob.
//
// Google's My Business Account Management API enforces a very low per-minute
// quota. This script waits a long upfront cooldown before a single discovery
// attempt (minimal retries) to avoid deepening the throttling. The token is
// read from the DB row (already refreshed + persisted by gbp_write_pathb.mjs).

import fs from "fs";
import path from "path";

const ROOT = process.cwd();
for (const f of [".env", ".env.tmp_pathb"]) {
  try {
    const t = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const l of t.split("\n")) {
      const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*?)"?\s*$/i);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  } catch {}
}
const DB_URL = process.env.DATABASE_URL;
if (!DB_URL) {
  console.error("MISSING DATABASE_URL");
  process.exit(1);
}
process.env.DATABASE_URL = DB_URL;

const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient();

const ACCOUNT_MGMT = "https://mybusinessaccountmanagement.googleapis.com/v1";
const USER_ID = "cmrtmthb500007j9c098x16fh";
const TARGET_LOCATION = "15717269968527128516";
const BUSINESS_NAME = "Right Hand Services By JP";

// Long cooldown so we don't re-trigger the per-minute quota mid-window.
const COOLDOWN_MS = parseInt(process.env.GBP_COOLDOWN_MS || "300000", 10); // default 5 min

async function gbpGet(url, attempts = 2) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.ok) return await res.json();
    const body = await res.text().catch(() => "");
    lastErr = `HTTP ${res.status}: ${body.slice(0, 200)}`;
    if ((res.status === 429 || res.status >= 500) && i < attempts - 1) {
      const backoff = 90_000; // 90s between minimal retries
      console.log(`  retryable ${res.status}, waiting ${backoff}ms (attempt ${i + 1}/${attempts})...`);
      await new Promise((r) => setTimeout(r, backoff));
      continue;
    }
    throw new Error(lastErr);
  }
  throw new Error(lastErr);
}

let accessToken;

async function main() {
  const row = await db.connection.findFirst({
    where: { platform: "google_business", userId: USER_ID, status: "connected" },
  });
  if (!row) {
    console.error("NO_ROW");
    process.exit(2);
  }
  if (!row.accessToken) {
    console.error("NO_ACCESS_TOKEN — re-run gbp_write_pathb.mjs first.");
    process.exit(3);
  }
  accessToken = row.accessToken;
  const expired = row.expiresAt ? row.expiresAt.getTime() < Date.now() + 60_000 : true;
  console.log("Row", row.id, "| token", expired ? "EXPIRED (refresh needed)" : "valid");

  if (expired) {
    console.error("Token expired; run gbp_write_pathb.mjs to refresh first.");
    process.exit(4);
  }

  console.log(`Cooling down ${COOLDOWN_MS / 1000}s before discovery (avoid quota)...`);
  await new Promise((r) => setTimeout(r, COOLDOWN_MS));

  const accData = await gbpGet(`${ACCOUNT_MGMT}/accounts`);
  const accounts = (accData.accounts || []).map((a) => ({
    id: a.name.replace("accounts/", ""),
    name: a.accountName || a.name,
  }));
  console.log("Accounts:", accounts.map((a) => `${a.name}(${a.id})`).join(", "));
  if (accounts.length === 0) {
    console.error("NO_ACCOUNTS managed by this Google user.");
    process.exit(5);
  }
  const account = accounts[0];

  const locData = await gbpGet(`${ACCOUNT_MGMT}/accounts/${account.id}/locations?pageSize=100`);
  const locations = (locData.locations || []).map((l) => ({
    locationId: l.name.split("/").pop(),
    title: l.title || l.locationName || l.name,
  }));
  console.log("Locations:", locations.map((l) => `${l.title}(${l.locationId})`).join(", "));

  const match = locations.find((l) => l.locationId === TARGET_LOCATION);
  console.log("Target location match:", match ? `${match.title} (${match.locationId})` : "NOT FOUND");

  const accountNameJson = JSON.stringify({
    accountId: account.id,
    accountName: BUSINESS_NAME,
    locations,
    defaultLocationId: TARGET_LOCATION,
    discovered: true,
  });

  await db.connection.update({
    where: { id: row.id },
    data: { accountName: accountNameJson, label: BUSINESS_NAME },
  });

  console.log("\nWROTE row", row.id);
  console.log("  accountId        :", account.id);
  console.log("  accountName      :", BUSINESS_NAME);
  console.log("  defaultLocationId:", TARGET_LOCATION);
  console.log("  locations        :", locations.length);
  console.log("Row is now publish-ready. Run: node scripts/gbp_test_post.mjs --dry-run");
}

main()
  .catch((e) => {
    console.error("DISCOVER_ERROR:", e.message);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
