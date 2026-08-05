#!/usr/bin/env bash
# Weekly LinkedIn health-check wrapper for the RHS crosspost pipeline.
# Loads .env, runs li-verify.ts, prints a one-line status for cron capture.
set -a
source "$(dirname "$0")/../.env"
set +a
cd "$(dirname "$0")/.."
npx tsx scripts/li-verify.ts 2>&1 | tail -8
