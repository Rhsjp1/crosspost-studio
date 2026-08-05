// scripts/fb-direct-diag.ts
// Validate the DIRECT Graph API FB worker (fb-worker.ts) without Composio.
// First run with DRY=1 to confirm wiring; then set FB_TOKEN and run live.
import { postToFb } from "@/lib/fb-worker";

async function main() {
  const dry = process.env.DRY === "1";
  const text = `DIAGNOSTIC TEST ${new Date().toISOString()} — please ignore`;
  const r = await postToFb("", { text, link_url: undefined }, undefined, dry);
  console.log(JSON.stringify(r, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
