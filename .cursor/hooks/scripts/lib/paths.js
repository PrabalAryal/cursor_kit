const path = require("path");

const HOOKS_DIR = path.resolve(__dirname, "..", "..");
const CURSOR_DIR = path.resolve(HOOKS_DIR, "..");
const STATE_DIR = path.join(HOOKS_DIR, "state");
const CONFIG_PATH = path.join(HOOKS_DIR, "hooks-config.json");
const PERMISSIONS_PATH = path.join(CURSOR_DIR, "permissions.json");
const DEFINITION_PATH = path.join(HOOKS_DIR, "hooks.json");
const CURSOR_HOOKS_JSON = path.join(CURSOR_DIR, "hooks.json");

module.exports = {
  HOOKS_DIR,
  CURSOR_DIR,
  STATE_DIR,
  CONFIG_PATH,
  PERMISSIONS_PATH,
  DEFINITION_PATH,
  CURSOR_HOOKS_JSON,
};
