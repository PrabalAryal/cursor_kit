/**
 * Shared on/off switch for every hook and tool in this directory.
 *
 * `config.json` is the single per-system source of truth for which hooks
 * and tools are active (see Software Compliance Requirements: "Create a
 * separate configuration file for Cursor Hooks to specify which hooks and
 * tools should be enabled or disabled on each system. If a hook or tool is
 * set to false, it should not be registered or executed on that particular
 * system.").
 *
 * Cursor's own `hooks.json` has no conditional-registration syntax, so
 * every hook listed there is always invoked by the agent runtime. The
 * closest in-repo equivalent to "not registered" is: the hook script
 * checks this module first and, if disabled, does no work and returns an
 * empty/allow response immediately — no pattern matching, no file I/O
 * beyond this check, no subprocess calls. Every hook script in this
 * directory must call `isHookEnabled(name)` as its first action.
 */
const fs = require("fs");
const path = require("path");
const { CONFIG_PATH } = require("./paths");

let cached = null;

// Machine-local overrides (gitignored). Same shape as hooks-config.json; only
// the keys you set win. Lets one developer switch a hook/tool off without
// changing the committed defaults for everyone else.
const LOCAL_CONFIG_PATH = path.join(
  path.dirname(CONFIG_PATH),
  "hooks-config.local.json",
);

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) || {};
  } catch {
    return null;
  }
}

function loadConfig() {
  if (cached) return cached;
  // Missing/corrupt config fails open (everything enabled) so a bad edit
  // can't silently disable compliance enforcement.
  const base = readJson(CONFIG_PATH) || {};
  const local = readJson(LOCAL_CONFIG_PATH) || {};
  cached = {
    hooks: { ...(base.hooks || {}), ...(local.hooks || {}) },
    tools: { ...(base.tools || {}), ...(local.tools || {}) },
  };
  return cached;
}

function isHookEnabled(name) {
  const value = loadConfig().hooks[name];
  return value !== false;
}

function isToolEnabled(name) {
  const value = loadConfig().tools[name];
  return value !== false;
}

/** Empty allow-shaped reply a disabled permission-style hook should emit. */
function allowReply() {
  return { permission: "allow" };
}

module.exports = { isHookEnabled, isToolEnabled, loadConfig, allowReply };
