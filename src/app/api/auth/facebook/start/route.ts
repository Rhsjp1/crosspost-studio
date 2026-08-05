import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { buildFbAuthUrl } from "@/lib/facebook";

// GET /api/auth/facebook/start
// Kicks off the Facebook OAuth flow using OUR OWN Meta app (not Composio), so we
// can obtain a PAGE-access token capable of posting to the RHS Page feed.
// Requires an authenticated session; the user id is embedded in `state`.
export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    if (!userId) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const authUrl = buildFbAuthUrl(userId);
    return NextResponse.redirect(authUrl);
  } catch (err) {
    console.error("[fb/start]", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
