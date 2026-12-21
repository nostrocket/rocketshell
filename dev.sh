#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

# package.json pins pnpm via packageManager; corepack runs that exact version.
if command -v corepack >/dev/null 2>&1; then
  if ! install_output=$(CI=true corepack pnpm install --frozen-lockfile 2>&1); then
    printf '%s\n' "$install_output" >&2
    exit 1
  fi
  exec corepack pnpm dev
else
  if ! install_output=$(CI=true pnpm install --frozen-lockfile 2>&1); then
    printf '%s\n' "$install_output" >&2
    exit 1
  fi
  exec pnpm dev
fi
