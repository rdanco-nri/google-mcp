#!/usr/bin/env bash
# Build dist/google-rob.mcpb, the Claude Desktop extension that Cowork reaches.
# Cowork can't reach a server listed under Local MCP servers, only an extension.
# The manifest lives in mcpb/manifest.json; its version comes from scripts/build-version.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/dist"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

(cd "$ROOT" && npm run build)

cp -R "$ROOT/dist" "$STAGE/dist"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/LICENSE" "$STAGE/"
cp "$ROOT/mcpb/icon.png" "$STAGE/icon.png"   # rendered from mcpb/icon.svg at 512x512

VERSION="$(bash "$ROOT/scripts/build-version.sh")"
node -e '
  const fs = require("fs");
  const [root, stage, version] = process.argv.slice(1);
  const m = JSON.parse(fs.readFileSync(root + "/mcpb/manifest.json", "utf8"));
  m.version = version;
  fs.writeFileSync(stage + "/manifest.json", JSON.stringify(m, null, 2) + "\n");
  console.log("manifest version", m.version);
' "$ROOT" "$STAGE" "$VERSION"

(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)

npx -y @anthropic-ai/mcpb@2 validate "$STAGE/manifest.json"
npx -y @anthropic-ai/mcpb@2 pack "$STAGE" "$OUT/google-rob.mcpb"
echo "Built $OUT/google-rob.mcpb"
