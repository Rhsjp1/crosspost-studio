import { db } from "@/lib/db";
import {
  GBP_PLATFORM,
  getValidAccessToken,
  createGbpPost,
  listGbpAccounts,
  GbpPostInput,
} from "@/lib/gbp";

export type GbpPostResult = {
  status: "success" | "not_connected" | "error";
  post_name?: string;
  detail?: string;
};

/**
 * GBP worker: publish `text` to the connected business's default location.
 *
 * Steps:
 *  1. Find the `google_business` Connection for the user.
 *  2. Get a valid access token (refreshes if expired).
 *  3. Read accountId + defaultLocationId from accountName JSON.
 *  4. Create a Local Post via the GBP API.
 *
 * `locationId` may be overridden to target a non-default location.
 */
export async function postToGbp(
  userId: string,
  input: GbpPostInput,
  locationIdOverride?: string,
  dryRun = false
): Promise<GbpPostResult> {
  const conn = await db.connection.findFirst({
    where: { platform: GBP_PLATFORM, userId, status: "connected" },
  });
  if (!conn) {
    return { status: "not_connected", detail: "No connected Google Business profile" };
  }

  // Hoisted so the catch block can read them for self-healing.
  let meta: {
    accountId?: string;
    defaultLocationId?: string;
    accountName?: string;
    locations?: Array<{ locationId: string; title: string }>;
  } = {};
  let accountId: string | undefined;
  let locationId: string | undefined;

  try {
    const accessToken = await getValidAccessToken(conn);
    meta = JSON.parse(conn.accountName || "{}") as typeof meta;
    locationId = locationIdOverride || meta.defaultLocationId;
    if (!locationId) {
      return { status: "error", detail: "Connection missing defaultLocationId" };
    }

    // Self-heal: the stored accountId may be a guessed candidate (e.g. a "fid"
    // or "Adwords_" value). If the live publish fails because the account path
    // is wrong (404/403), discover the authoritative accountId from Google and
    // retry once. Each attempt is a real network call, so this only runs on a
    // genuine failure path — never for dry-run.
    accountId = meta.accountId;
    if (!accountId) {
      return { status: "error", detail: "Connection missing accountId" };
    }

    const res = await createGbpPost(accessToken, accountId, locationId, input, dryRun);
    if (dryRun) {
      const plan = res._dryRun!;
      const locTitle =
        meta.locations?.find((l) => l.locationId === locationId)?.title ||
        meta.accountName ||
        locationId;
      return {
        status: "success",
        post_name: "dry-run",
        detail: JSON.stringify({
          dryRun: true,
          accountId,
          locationId,
          locationTitle: locTitle,
          request: plan,
        }),
      };
    }

    return { status: "success", post_name: res.name };
  } catch (err) {
    const message = String(err).slice(0, 400);
    // Self-heal only on a real publish attempt (not dry-run) when the account
    // path is rejected. Re-discover the authoritative accountId and retry once.
    const isAccountPathFailure =
      /404|403|account|not found|permission/i.test(message);
    if (dryRun || !isAccountPathFailure || locationIdOverride) {
      return { status: "error", detail: message };
    }
    try {
      const token2 = await getValidAccessToken(conn);
      const accounts = await listGbpAccounts(token2);
      if (accounts.length === 0) {
        return { status: "error", detail: `${message} | auto-discovery found no GBP accounts` };
      }
      const realAccountId = accounts[0].id;
      // Persist the corrected accountId so future posts don't re-trigger healing.
      const updatedMeta = { ...JSON.parse(conn.accountName || "{}"), accountId: realAccountId };
      await db.connection.update({
        where: { id: conn.id },
        data: { accountName: JSON.stringify(updatedMeta) },
      });
      const retry = await createGbpPost(token2, realAccountId, locationId!, input, false);
      return {
        status: "success",
        post_name: retry.name,
        detail: `accountId auto-corrected ${meta.accountId} → ${realAccountId}`,
      };
    } catch (healErr) {
      return {
        status: "error",
        detail: `${message} | auto-heal failed: ${String(healErr).slice(0, 200)}`,
      };
    }
  }
}

/** Persist a GBP post attempt to history (mirrors crosspost history logging). */
export async function logGbpPost(details: Record<string, unknown>): Promise<void> {
  try {
    await db.historyEvent.create({
      data: { action: "gbp_post", details: JSON.stringify(details) },
    });
  } catch {
    // non-fatal
  }
}
