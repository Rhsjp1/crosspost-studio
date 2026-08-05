import { db } from "@/lib/db";

const GRAPH_BASE = "https://graph.facebook.com";

/**
 * Worker that posts directly to a Facebook Page feed via the Graph API
 * (bypassing Composio, whose managed FB app issues PRIVATE/user tokens that
 * cannot post to a Page feed — Graph rejects with (#200) "requires
 * pages_manage_posts with page token").
 *
 * Requires a PAGE-access token (not a user token) stored in the Connection
 * row's accountName JSON as `accessToken`, plus `pageId`.
 *
 * Mirrors gbp-worker.ts (direct Google integration) in structure.
 */
export async function postToFb(
  _userId: string,
  input: { text?: string; link_url?: string; media_url?: string },
  _opts?: unknown,
  dryRun = false
): Promise<{ status: "success" | "not_connected" | "error"; post_name?: string | null; detail?: string | null }> {
  // 1. Resolve the FB Connection row (platform facebook, connected).
  const conn = await db.connection.findFirst({
    where: { platform: "facebook", status: "connected" },
    orderBy: { updatedAt: "desc" },
  });
  if (!conn) {
    return { status: "not_connected", detail: "No connected Facebook account" };
  }

  // 2. Pull stored metadata (pageId, accessToken).
  let meta: { pageId?: string; accessToken?: string; alias?: string; isDefault?: boolean } = {};
  try {
    meta = JSON.parse(conn.accountName || "{}");
  } catch {
    // ignore
  }
  const pageId = meta.pageId || undefined;
  const storedToken = meta.accessToken;

  if (!pageId) {
    return { status: "not_connected", detail: "Missing pageId in FB connection metadata" };
  }
  if (!storedToken) {
    return { status: "not_connected", detail: "Missing accessToken — supply a PAGE-access token (not user token)" };
  }

  // Derive a PAGE-access token from the stored token. Works whether the stored
  // token is a user token or already a page token. Posting to {pageId}/feed
  // REQUIRES a page token with pages_manage_posts (Graph rejects user tokens
  // with (#200)). This also auto-refreshes the page token while the source
  // token is valid.
  let accessToken = storedToken;
  try {
    const der = await fetch(
      `${GRAPH_BASE}/v20.0/${pageId}?fields=access_token&access_token=${encodeURIComponent(storedToken)}`
    );
    const derData = (await der.json()) as { access_token?: string; error?: { message?: string; code?: number } };
    if (derData.access_token) {
      accessToken = derData.access_token;
    } else if (derData.error) {
      return {
        status: "error",
        detail: `Token derivation failed: ${derData.error.message}${derData.error.code ? ` (code ${derData.error.code})` : ""}`,
      };
    }
  } catch (e) {
    return { status: "error", detail: `Token derivation error: ${String(e).slice(0, 200)}` };
  }

  const message = (input.text || "").slice(0, 63206); // Graph max ~63k chars

  if (dryRun) {
    return {
      status: "success",
      detail: "dry_run — would POST to " + `${GRAPH_BASE}/v20.0/${pageId}/feed`,
    };
  }

  // 3. POST to the Page feed.
  const url = `${GRAPH_BASE}/v20.0/${pageId}/feed`;
  const params = new URLSearchParams();
  params.set("message", message);
  params.set("access_token", accessToken);
  if (input.link_url) params.set("link", input.link_url);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    const data = (await res.json()) as { id?: string; error?: { message?: string; code?: number; type?: string } };
    if (!res.ok || data.error) {
      const err = data.error;
      return {
        status: "error",
        detail: `Graph ${res.status}: ${err?.message || "unknown error"}${err?.code ? ` (code ${err.code})` : ""}`,
      };
    }
    return { status: "success", post_name: data.id || null, detail: "published" };
  } catch (e) {
    return { status: "error", detail: String(e).slice(0, 300) };
  }
}
