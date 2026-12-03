# google-rob (Cowork plugin)

The behavior layer for the **Google (Rob)** Claude Desktop extension. The extension (`mcpb/manifest.json`) runs this server on the Mac and provides the tools. This plugin holds one skill that tells Claude when and how to use them. The plugin defines no server, because plugins run in Claude's sandbox, which can't reach the sign-in in `~/.google-mcp`.

## Build and install

```bash
npm run build:cowork   # dist/google-rob.mcpb and dist/google-rob.plugin, same version
```

- Extension: drag `dist/google-rob.mcpb` onto Claude Desktop → Settings → Desktop app → Extensions.
- Plugin: open `dist/google-rob.plugin` in a Cowork chat, or upload it in Customize, and save it.

Rebuild and reinstall both after changing either. Both carry `<package.json version>+<git sha>`.

## Contract with the extension

Cowork names the extension's tools `mcp__remote-devices__<display_name, non [A-Za-z0-9_-] replaced by _>__<tool>` (`Google (Rob)` → `mcp__remote-devices__Google__Rob___search_emails`). The skill uses `{{DISPLAY_NAME}}` and `{{TOOL_PREFIX}}` placeholders that `scripts/build-plugin.sh` fills from `mcpb/manifest.json`. The build fails if the skill names a tool `src/tools.ts` doesn't define.
