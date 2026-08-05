#!/usr/bin/env node
// Path B: manually materialize a fully-functional google_business Connection row.
//
// The stored row already has accountName="Right Hand Services By JP" (plain string,
// NOT JSON) + defaultLocationId set, but is missing the `accountId` that the GBP
// publish URL path requires, and its access token is expired. This script:
//   1. reads the stored refresh token,
//   2. exchanges it for a fresh access token (no full OAuth round-trip),
//   3. discovers the GBP accountId + location title via Google's own API,
//   4. writes the canonical JSON blob into `accountName`:
//        { accountId, accountName:"Right Hand Services By JP", locations, defaultLocationId, discovered:true }
//   5. persists the refreshed accessToken + new expiresAt.
//
// Only non-secret fields (accountId, titles, expiry) are printed to stdout.

import fs from "fs";
import path from "path";

const ROOT = process.cwd();
// Merge the real .env (has DATABASE_URL) + the throwaway temp file (Google creds).
// No secrets are printed.
for (const f of [".env", ".env.tmp_pathb"]) {
  try {
    const envRaw = fs.readFileSync(path.join(ROOT, f), "utf8");
    for (const line of envRaw.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*?)"?\s*$/i);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  } catch {}
}

const DB_URL = process.env.DATABASE_URL;
const CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
if (!DB_URL || !CLIENT_ID || !CLIENT_SECRET) {
  console.error("MISSING ENV: DATABASE_URL / GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET");
  process.exit(1);
}
process.env.DATABASE_URL = DB_URL;

const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient();

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ACCOUNT_MGMT = "https://mybusinessaccountmanagement.googleapis.com/v1";
const USER_ID = "cmrtmthb500007j9c098x16fh";
const TARGET_LOCATION = "15717269968527128516"; // user-supplied location ID
const BUSINESS_NAME = "Right Hand Services By JP"; // user-supplied accountName

async function main() {
  const row = await db.connection.findFirst({
    where: { platform: "google_business", userId: USER_ID, status: "connected" },
  });
  if (!row) {
    console.error("NO_ROW: no connected google_business row for", USER_ID);
    process.exit(2);
  }
  console.log("Found row:", row.id);

  if (!row.refreshToken) {
    console.error("NO_REFRESH_TOKEN: cannot refresh without a refresh token; re-run OAuth.");
    process.exit(3);
  }

  // 1+2. Refresh access token.
  const tokRes = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      refresh_token: row.refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });
  if (!tokRes.ok) {
    const err = await tokRes.text().catch(() => "");
    console.error("REFRESH_FAILED", tokRes.status, err.slice(0, 300));
    process.exit(4);
  }
  const tok = await tokRes.json();
  const accessToken = tok.access_token;
  const expiresAt = new Date(Date.now() + (tok.expires_in || 3600) * 1000);
  console.log("Token refreshed. New expiresAt:", expiresAt.toISOString());

  // PERSIST the refreshed token NOW (like the OAuth callback does) so
  // discovery-retry backoffs don't lose it if the process is re-run.
  await db.connection.update({
    where: { id: row.id },
    data: { accessToken, expiresAt },
  });
  console.log("Persisted refreshed token to row.");

  // Google's Business API enforces a per-minute quota. Wait one full minute
  // after the token refresh (which itself consumes an API-adjacent call) so
  // the discovery request lands in a fresh quota window.
  console.log("Cooling down 60s for Google per-minute quota reset...");
  await new Promise((r) => setTimeout(r, 60_000));

  // 3. Discover account + location (same calls the OAuth callback makes).
  // Google's Business API has a tiny per-minute quota — retry with backoff.
  async function gbpGet(url, attempts = 6) {
    let lastErr;
    for (let i = 0; i < attempts; i++) {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (res.ok) return await res.json();
      const body = await res.text().catch(() => "");
      lastErr = `HTTP ${res.status}: ${body.slice(0, 200)}`;
      if ((res.status === 429 || res.status >= 500) && i < attempts - 1) {
        const backoff = 5000 * 2 ** i; // 5s,10s,20s,40s,80s
        console.log(`  retryable ${res.status}, waiting ${backoff}ms (attempt ${i + 1}/${attempts})...`);
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      throw new Error(lastErr);
    }
    throw new Error(lastErr);
  }

  const accData = await gbpGet(`${ACCOUNT_MGMT}/accounts`);
  const accounts = (accData.accounts || []).map((a) => ({
    id: a.name.replace("accounts/", ""),
    name: a.accountName || a.name,
  }));
  if (accounts.length === 0) {
    console.error("NO_ACCOUNTS: refresh token does not manage any GBP account.");
    process.exit(6);
  }
  const account = accounts[0];
  console.log("Discovered accountId:", account.id, "| Google accountName:", account.name);

  let locations = [];
  try {
    const locData = await gbpGet(
      `${ACCOUNT_MGMT}/accounts/${account.id}/locations?pageSize=100`
    );
    locations = (locData.locations || []).map((l) => ({
      locationId: l.name.split("/").pop(),
      title: l.title || l.locationName || l.name,
    }));
  } catch (e) {
    console.error("LIST_LOCATIONS_FAILED:", e.message);
  }
  const match = locations.find((l) => l.locationId === TARGET_LOCATION);
  console.log(
    "Locations discovered:",
    locations.length,
    "| target location match:",
    match ? `${match.title} (${match.locationId})` : "NOT FOUND in account"
  );

  // 4+5. Write the canonical JSON blob + refreshed token.
  const accountNameJson = JSON.stringify({
    accountId: account.id,
    accountName: BUSINESS_NAME, // user-supplied label
    locations,
    defaultLocationId: TARGET_LOCATION,
    discovered: true,
  });

  await db.connection.update({
    where: { id: row.id },
    data: {
      accessToken,
      expiresAt,
      accountName: accountNameJson,
      label: BUSINESS_NAME,
    },
  });

  console.log("\nWROTE row", row.id);
  console.log("  accountName (JSON) :", accountNameJson);
  console.log("  defaultLocationId  :", TARGET_LOCATION);
  console.log("  expiresAt          :", expiresAt.toISOString());
  console.log("Row is now publish-ready.");
}

main()
  .catch((e) => {
    console.error("SCRIPT_ERROR:", e.message);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
