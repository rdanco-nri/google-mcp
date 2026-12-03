#!/usr/bin/env bash
# Print the shared artifact version: <package.json version>+<git sha>[.dirty]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
SHA="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo local)"
if [ -n "$(git -C "$ROOT" status --porcelain -- src mcpb cowork-plugin scripts package.json package-lock.json 2>/dev/null | head -1)" ]; then
  SHA="$SHA.dirty"
fi
echo "$VERSION+$SHA"
