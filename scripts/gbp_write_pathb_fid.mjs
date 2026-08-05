#!/usr/bin/env node
// Path B (fid variant): materialize a fully-functional google_business row
// WITHOUT calling Google's account/location discovery API (which 403s when the
// My Business API is disabled, and is quota-limited). Instead we take the
// accountId ("fid") the user already read from the Business Profile UI.
//
// Steps:
//   1. read stored refresh token
//   2. exchange it for a fresh access token (no full OAuth round-trip)
//   3. write the canonical JSON blob using the user-supplied fid + locationId
//   4. persist refreshed accessToken + new expiresAt
// No Google Business API discovery call is made, so this works even if the API
// is disabled (the actual publish call is the only thing that still needs it).

import fs from "fs";
import path from "path";

const ROOT = process.cwd();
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
if (!DB_URL) { console.error("MISSING DATABASE_URL"); process.exit(1); }

const { PrismaClient } = await import("@prisma/client");
const db = new PrismaClient();

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USER_ID = "cmrtmthb500007j9c098x16fh";
const FID = "17351239935531002324";         // user-supplied accountId ("fid")
const TARGET_LOCATION = "15717269968527128516"; // user-supplied locationId
const BUSINESS_NAME = "Right Hand Services By JP";

async function main() {
  const row = await db.connection.findFirst({
    where: { platform: "google_business", userId: USER_ID, status: "connected" },
  });
  if (!row) { console.error("NO_ROW: no connected google_business row for", USER_ID); process.exit(2); }
  console.log("Found row:", row.id);
  if (!row.refreshToken) { console.error("NO_REFRESH_TOKEN: re-run OAuth connect."); process.exit(3); }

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

  // Persist refreshed token immediately (mirror OAuth callback).
  await db.connection.update({ where: { id: row.id }, data: { accessToken, expiresAt } });
  console.log("Persisted refreshed token to row.");

  // 3+4. Write canonical JSON blob using supplied fid (no API discovery).
  const accountNameJson = JSON.stringify({
    accountId: FID,
    accountName: BUSINESS_NAME,
    locations: [{ locationId: TARGET_LOCATION, title: BUSINESS_NAME }],
    defaultLocationId: TARGET_LOCATION,
    discovered: true,
    source: "path-b-fid",
  });

  await db.connection.update({
    where: { id: row.id },
    data: { accessToken, expiresAt, accountName: accountNameJson, label: BUSINESS_NAME },
  });

  console.log("\nWROTE row", row.id);
  console.log("  accountName (JSON) :", accountNameJson);
  console.log("  defaultLocationId  :", TARGET_LOCATION);
  console.log("  expiresAt          :", expiresAt.toISOString());
  console.log("Row is now publish-ready (accountId supplied via fid).");
}

main().catch((e) => { console.error("SCRIPT_ERROR:", e.message); process.exit(1); })
  .finally(() => db.$disconnect());
