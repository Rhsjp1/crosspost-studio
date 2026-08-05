/**
 * Facebook direct OAuth integration (mirrors src/lib/gbp.ts).
 *
 * Unlike Composio's managed FB app — which issues PRIVATE/user tokens that
 * cannot post to a Page feed — this flow uses OUR OWN Meta app so we can
 * exchange the user token for a PAGE-access token (required by Graph to post
 * to {pageId}/feed, which rejects user tokens with (#200)).
 *
 * Authorized redirect URIs (register BOTH in the Meta app dashboard):
 *   https://crosspost-studio-azure.vercel.app/api/auth/facebook/callback
 *   http://localhost:3000/api/auth/facebook/callback
 *
 * Required scopes: pages_show_list, pages_read_engagement, pages_manage_posts
 */

const TOKEN_URL = "https://graph.facebook.com/v20.0/oauth/access_token";
const EXCHANGE_URL = "https://graph.facebook.com/v20.0/oauth/access_token"; // long-lived + page token
const GRAPH_BASE = "https://graph.facebook.com";

export const FB_SCOPE = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
].join(",");

export function fbClientConfig() {
  const clientId = process.env.FB_APP_ID;
  const clientSecret = process.env.FB_APP_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Missing FB_APP_ID / FB_APP_SECRET env vars");
  }
  return { clientId, clientSecret };
}

export function fbRedirectUri(): string {
  const base =
    process.env.FB_REDIRECT_URI ||
    process.env.NEXTAUTH_URL ||
    "http://localhost:3000";
  return `${base.replace(/\/$/, "")}/api/auth/facebook/callback`;
}

export function buildFbAuthUrl(state: string): string {
  const { clientId } = fbClientConfig();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: fbRedirectUri(),
    response_type: "code",
    scope: FB_SCOPE,
    state,
  });
  return `https://www.facebook.com/v20.0/dialog/oauth?${params.toString()}`;
}

type TokenResponse = {
  access_token: string;
  token_type?: string;
  expires_in?: number;
};

/** Exchange the OAuth code for a short-lived USER access token. */
export async function exchangeCodeForUserToken(code: string): Promise<TokenResponse> {
  const { clientId, clientSecret } = fbClientConfig();
  const res = await fetch(
    `${EXCHANGE_URL}?` +
      new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: fbRedirectUri(),
        code,
      }).toString(),
    { method: "GET" }
  );
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`FB user-token exchange failed (${res.status}): ${err.slice(0, 300)}`);
  }
  return (await res.json()) as TokenResponse;
}

/** Swap a short-lived user token for a long-lived (60-day) user token. */
export async function exchangeLongLivedUserToken(shortToken: string): Promise<TokenResponse> {
  const { clientId, clientSecret } = fbClientConfig();
  const res = await fetch(
    `${EXCHANGE_URL}?` +
      new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: clientId,
        client_secret: clientSecret,
        fb_exchange_token: shortToken,
      }).toString(),
    { method: "GET" }
  );
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`FB long-lived token exchange failed (${res.status}): ${err.slice(0, 300)}`);
  }
  return (await res.json()) as TokenResponse;
}

/**
 * Given a (long-lived) user token, return the PAGE-access token for the target
 * page. Posts to a Page feed REQUIRE this page token.
 */
export async function getPageAccessToken(
  userToken: string,
  pageId: string
): Promise<{ pageAccessToken: string; pageName?: string }> {
  const res = await fetch(
    `${GRAPH_BASE}/v20.0/${pageId}?fields=access_token,name&access_token=${encodeURIComponent(userToken)}`
  );
  const data: any = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(
      `FB page-token derivation failed: ${data?.error?.message || JSON.stringify(data).slice(0, 200)}`
    );
  }
  return { pageAccessToken: data.access_token, pageName: data.name };
}

/** List the pages the user token can manage (for discovery / default selection). */
export async function listFbPages(userToken: string): Promise<Array<{ id: string; name: string; access_token?: string }>> {
  const res = await fetch(
    `${GRAPH_BASE}/v20.0/me/accounts?access_token=${encodeURIComponent(userToken)}`
  );
  const data: any = await res.json();
  if (!res.ok) {
    throw new Error(`FB me/accounts failed: ${data?.error?.message || JSON.stringify(data).slice(0, 200)}`);
  }
  return (data.data || []).map((p: any) => ({ id: p.id, name: p.name, access_token: p.access_token }));
}
