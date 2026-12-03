#!/usr/bin/env bash
# Build dist/google-rob.plugin (Cowork plugin) from cowork-plugin/.
# Fails if the skill names a tool the server doesn't define.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/dist"
STAGE="$(mktemp -d)"
PKG="$(mktemp -d)"
trap 'rm -rf "$STAGE" "$PKG"' EXIT
VERSION="$(bash "$ROOT/scripts/build-version.sh")"

# A backticked snake_case word in the skill is a tool name; each must be defined in src/tools.ts.
node -e '
  const fs = require("fs");
  const root = process.argv[1];
  const known = new Set([...fs.readFileSync(root + "/src/tools.ts", "utf8").matchAll(/^\s*name: "([a-z_]+)",/gm)].map((m) => m[1]));
  const skill = fs.readFileSync(root + "/cowork-plugin/skills/google-rob/SKILL.md", "utf8");
  const used = [...new Set([...skill.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]))];
  const missing = used.filter((n) => !known.has(n));
  if (missing.length) { console.error("Skill references unknown tools: " + missing.join(", ")); process.exit(1); }
  console.log(`skill references ${used.length} tools, all defined (server has ${known.size})`);
' "$ROOT"

cp -R "$ROOT/cowork-plugin/." "$STAGE/"

# Cowork names extension tools mcp__remote-devices__<display_name with non [A-Za-z0-9_-] -> _>__<tool>.
# Fill the skill's placeholders from mcpb/manifest.json so the two never drift.
node -e '
  const fs = require("fs");
  const [manifest, skill] = process.argv.slice(1);
  const name = JSON.parse(fs.readFileSync(manifest, "utf8")).display_name;
  const prefix = "mcp__remote-devices__" + name.replace(/[^A-Za-z0-9_-]/g, "_") + "__";
  let s = fs.readFileSync(skill, "utf8").replaceAll("{{DISPLAY_NAME}}", name).replaceAll("{{TOOL_PREFIX}}", prefix);
  const left = s.match(/\{\{[A-Z_]+\}\}/);
  if (left) { console.error("Unfilled placeholder in skill: " + left[0]); process.exit(1); }
  fs.writeFileSync(skill, s);
  console.log("tool prefix " + prefix);
' "$ROOT/mcpb/manifest.json" "$STAGE/skills/google-rob/SKILL.md"
node -e '
  const fs = require("fs");
  const [file, version] = process.argv.slice(1);
  const p = JSON.parse(fs.readFileSync(file, "utf8"));
  p.version = version;
  fs.writeFileSync(file, JSON.stringify(p, null, 2) + "\n");
' "$STAGE/.claude-plugin/plugin.json" "$VERSION"

mkdir -p "$OUT"
(cd "$STAGE" && zip -qr "$PKG/google-rob.plugin" . -x "*.DS_Store")
cp "$PKG/google-rob.plugin" "$OUT/google-rob.plugin"
echo "Built $OUT/google-rob.plugin ($VERSION)"
