#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

# package.json pins pnpm via packageManager; corepack runs that exact version.
if command -v corepack >/dev/null 2>&1; then
  CI=true corepack pnpm install --frozen-lockfile
  exec corepack pnpm dev
else
  CI=true pnpm install --frozen-lockfile
  exec pnpm dev
fi
