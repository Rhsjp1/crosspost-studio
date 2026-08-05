import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  exchangeCodeForUserToken,
  exchangeLongLivedUserToken,
  getPageAccessToken,
  listFbPages,
} from "@/lib/facebook";

// GET /api/auth/facebook/callback
// Meta OAuth redirect target. Exchanges the code for a USER token, upgrades it
// to a long-lived token, derives the PAGE-access token for the RHS Page, and
// stores it in the `facebook` Connection row (accountName.accessToken) — exactly
// where src/lib/fb-worker.ts reads it. This is the "sign in and authorize"
// path that replaces manual Graph Explorer token copy-paste.
//
// NOTE: this static route takes precedence over /api/auth/[...nextauth] for the
// exact path /api/auth/facebook/callback.

// Target RHS Page. Override via FB_PAGE_ID env if it ever changes.
const RHS_PAGE_ID = process.env.FB_PAGE_ID || "241304666368809";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state"); // = userId
  const error = searchParams.get("error");
  const base = process.env.NEXTAUTH_URL || "http://localhost:3000";

  if (error) {
    console.error("[fb callback] Meta error:", error);
    return NextResponse.redirect(`${base}?section=connections&fb_error=${encodeURIComponent(error)}`);
  }
  if (!code || !state) {
    return NextResponse.redirect(`${base}?section=connections&fb_error=missing_params`);
  }

  try {
    // 1. code -> short-lived user token
    const shortUser = await exchangeCodeForUserToken(code);
    // 2. short-lived -> long-lived (60-day) user token
    const longUser = await exchangeLongLivedUserToken(shortUser.access_token);
    const userToken = longUser.access_token;

    // 3. Resolve the RHS Page token. Prefer the explicitly-targeted page; fall
    //    back to the first page the token can manage.
    let pageAccessToken: string | undefined;
    let pageId = RHS_PAGE_ID;
    let pageName: string | undefined;

    try {
      const derived = await getPageAccessToken(userToken, pageId);
      pageAccessToken = derived.pageAccessToken;
      pageName = derived.pageName;
    } catch {
      // Targeted page derivation failed — try the managed-pages list.
      const pages = await listFbPages(userToken);
      const target = pages.find((p) => p.id === pageId) || pages[0];
      if (target?.access_token) {
        pageAccessToken = target.access_token;
        pageName = target.name;
      }
    }

    if (!pageAccessToken) {
      return NextResponse.redirect(
        `${base}?section=connections&fb_error=no_page_token (ensure the logged-in user is an admin of the RHS Page with pages_manage_posts)`
      );
    }

    // 4. Persist the page-access token into the facebook Connection row.
    const expiresAt = longUser.expires_in
      ? new Date(Date.now() + longUser.expires_in * 1000)
      : null;

    const existing = await db.connection.findFirst({
      where: { platform: "facebook", userId: state },
    });
    const accountName = JSON.stringify({
      pageId,
      alias: "main",
      isDefault: true,
      accessToken: pageAccessToken,
      pageName: pageName || "Right Hand Services By JP",
      discovered: true,
    });

    if (existing) {
      await db.connection.update({
        where: { id: existing.id },
        data: { status: "connected", accountName, expiresAt },
      });
    } else {
      await db.connection.create({
        data: {
          platform: "facebook",
          status: "connected",
          userId: state,
          accountName,
          expiresAt,
          label: "Facebook — Right Hand Services By JP",
        },
      });
    }

    await db.historyEvent.create({
      data: { action: "fb_connected", details: JSON.stringify({ pageId, pageName }) },
    });

    return NextResponse.redirect(`${base}?section=connections&fb=connected`);
  } catch (err) {
    console.error("[fb callback]", err);
    return NextResponse.redirect(
      `${base}?section=connections&fb_error=${encodeURIComponent(String(err).slice(0, 160))}`
    );
  }
}
