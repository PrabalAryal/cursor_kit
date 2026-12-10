#!/usr/bin/env node
/**
 * Copies `.cursor/hooks/hooks.json` into `.cursor/hooks.json`, omitting
 * any script whose name is false in hooks-config.json.
 *
 *   npm run hooks:sync
 */
const fs = require("fs");
const { isHookEnabled } = require("./hook_toggle");
const { DEFINITION_PATH, CURSOR_HOOKS_JSON } = require("./paths");

function hookNameFromCommand(command) {
  const match = String(command || "").match(
    /hooks\/scripts\/([a-z0-9-]+)\.js/i,
  );
  return match ? match[1] : null;
}

function sync() {
  const definition = JSON.parse(fs.readFileSync(DEFINITION_PATH, "utf8"));
  const output = { version: definition.version || 1, hooks: {} };

  for (const [event, entries] of Object.entries(definition.hooks || {})) {
    const kept = (entries || []).filter((entry) => {
      const name = hookNameFromCommand(entry.command);
      return !name || isHookEnabled(name);
    });
    if (kept.length > 0) {
      output.hooks[event] = kept;
    }
  }

  const encoded = `${JSON.stringify(output, null, 2)}\n`;
  fs.writeFileSync(CURSOR_HOOKS_JSON, encoded);
  return output;
}

if (require.main === module) {
  sync();
}

module.exports = { sync, hookNameFromCommand };
