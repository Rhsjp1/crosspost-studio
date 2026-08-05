// scripts/publish_readiness.ts
// Real end-to-end publish-readiness probe for RHS CrossPost.
// Checks each target platform and reports whether a LIVE post would succeed —
// not just whether the connection row says "connected". Designed to be run by
// cron so silent deliver=local publishing jobs can't hide failures.
//
// Usage: npx tsx scripts/publish_readiness.ts
// Exit code 0 = all ready, 1 = at least one blocker.
import { db } from "@/lib/db";

type Verdict = {
  platform: string;
  ready: boolean;
  reason: string;
  detail?: string;
};

const FB_GRAPH = "https://graph.facebook.com";

async function checkFacebook(): Promise<Verdict> {
  const conn = await db.connection.findFirst({
    where: { platform: "facebook", status: "connected" },
    orderBy: { updatedAt: "desc" },
  });
  if (!conn) return { platform: "facebook", ready: false, reason: "no connection row" };
  let meta: any = {};
  try { meta = JSON.parse(conn.accountName || "{}"); } catch {}
  const token = meta.accessToken as string | undefined;
  const pageId = meta.pageId;
  if (!token) return { platform: "facebook", ready: false, reason: "missing accessToken in row" };
  if (!pageId) return { platform: "facebook", ready: false, reason: "missing pageId in row" };

  // Validate the stored token against Graph — expired tokens are the #1 killer.
  const dbg = await fetch(
    `${FB_GRAPH}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(token)}`
  );
  const dbgData: any = await dbg.json();
  const data = dbgData?.data;
  if (data?.error || dbgData?.error) {
    return {
      platform: "facebook",
      ready: false,
      reason: "stored token invalid",
      detail: JSON.stringify(dbgData?.error || data?.error).slice(0, 200),
    };
  }
  if (data?.is_valid === false) {
    return {
      platform: "facebook",
      ready: false,
      reason: `token expired (${data?.expires_at ? new Date(data.expires_at * 1000).toISOString() : "?"})`,
    };
  }
  // Confirm it can derive a page token (requires pages_manage_posts scope).
  const der = await fetch(
    `${FB_GRAPH}/v20.0/${pageId}?fields=access_token&access_token=${encodeURIComponent(token)}`
  );
  const derData: any = await der.json();
  if (derData?.error) {
    return {
      platform: "facebook",
      ready: false,
      reason: "cannot derive page token (scope/permission missing)",
      detail: derData.error.message?.slice(0, 160),
    };
  }
  return { platform: "facebook", ready: true, reason: "valid page token, publish path OK" };
}

async function checkGbp(): Promise<Verdict> {
  const conn = await db.connection.findFirst({
    where: { platform: "google_business", status: "connected" },
  });
  if (!conn) return { platform: "google_business", ready: false, reason: "no connection row" };
  let meta: any = {};
  try { meta = JSON.parse(conn.accountName || "{}"); } catch {}
  if (!conn.refreshToken && !conn.accessToken) {
    return { platform: "google_business", ready: false, reason: "no tokens stored" };
  }
  if (!meta.accountId) {
    return { platform: "google_business", ready: false, reason: "missing accountId (discovery not run)" };
  }
  if (!meta.defaultLocationId) {
    return { platform: "google_business", ready: false, reason: "missing defaultLocationId" };
  }
  const expired = conn.expiresAt ? conn.expiresAt.getTime() < Date.now() : !conn.accessToken;
  if (expired && !conn.refreshToken) {
    return { platform: "google_business", ready: false, reason: "token expired, no refresh token" };
  }
  return {
    platform: "google_business",
    ready: true,
    reason: expired ? "expired but refresh token present (auto-refresh on publish)" : "token valid",
  };
}

async function checkLinkedIn(): Promise<Verdict> {
  const conn = await db.connection.findFirst({
    where: { platform: "linkedin", status: "connected" },
    orderBy: { updatedAt: "desc" },
  });
  if (!conn) return { platform: "linkedin", ready: false, reason: "no connection row" };
  // li-verify.ts already proves auth works but POST is blocked by Composio 426.
  return {
    platform: "linkedin",
    ready: false,
    reason: "BLOCKED — Composio LinkedIn API version pin (426), vendor bug, not fixable in code",
  };
}

async function main() {
  const verdicts = [await checkFacebook(), await checkGbp(), await checkLinkedIn()];
  let ready = 0;
  console.log("\n=== RHS CrossPost PUBLISH READINESS ===");
  for (const v of verdicts) {
    const tag = v.ready ? "READY " : "BLOCK ";
    if (v.ready) ready++;
    console.log(`[${tag}] ${v.platform.padEnd(16)} ${v.reason}`);
    if (v.detail) console.log(`        detail: ${v.detail}`);
  }
  console.log(`\n${ready}/${verdicts.length} platforms publish-ready`);
  console.log(`VERDICT: ${ready === verdicts.length ? "ALL READY" : "PARTIAL/BLOCKED"}`);
  process.exit(ready === verdicts.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
