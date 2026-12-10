const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ALIASES = {
  semgrep: ["opengrep"],
  opengrep: ["semgrep"],
};

function existing(filePath) {
  return filePath && fs.existsSync(filePath) ? filePath : null;
}

function probe(bin, args) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    windowsHide: true,
  });
  return !result.error && result.status === 0 ? bin : null;
}

function namesFor(name) {
  return [name, ...(ALIASES[name] || [])];
}

const KIT_DIR_NAMES = [".compliance", "compliance"];

/**
 * Resolve a hooks-config tool to a local binary.
 * Order: <kit>/tools/bin, legacy tools/bin (both under kitRoot), then
 * node_modules/.bin of appRoot, kitRoot and the kit folder (multi-repo install),
 * then PATH.
 * `appRoot` defaults to `kitRoot` (monorepo).
 */
function findTool(kitRoot, name, appRoot = kitRoot) {
  const isWin = process.platform === "win32";

  for (const toolName of namesFor(name)) {
    const file = isWin && toolName !== "npm" ? `${toolName}.exe` : toolName;
    const cmdFile = isWin ? `${toolName}.cmd` : toolName;
    const candidates = [
      ...KIT_DIR_NAMES.map((d) => path.join(kitRoot, d, "tools", "bin", file)),
      path.join(kitRoot, "tools", "bin", file),
      path.join(appRoot, "node_modules", ".bin", cmdFile),
      path.join(kitRoot, "node_modules", ".bin", cmdFile),
      ...KIT_DIR_NAMES.map((d) => path.join(kitRoot, d, "node_modules", ".bin", cmdFile)),
    ];
    for (const candidate of candidates) {
      const hit = existing(candidate);
      if (hit) return hit;
    }
  }

  for (const toolName of namesFor(name)) {
    const versionArgs = toolName === "gitleaks" ? ["version"] : ["--version"];
    const hit = probe(toolName, versionArgs) || probe(toolName, ["--version"]);
    if (hit) return hit;
  }
  return null;
}

/**
 * A kit config file (e.g. `.gitleaks.toml`): `.compliance/<name>` first, then
 * the legacy project-root copy. Returns an absolute path, or null when neither
 * exists.
 */
function findKitFile(kitRoot, name) {
  return (
    KIT_DIR_NAMES.map((d) => existing(path.join(kitRoot, d, name))).find(Boolean) ||
    existing(path.join(kitRoot, name))
  );
}

/** A file inside the kit folder only (no project-root fallback); absolute path or null. */
function findKitOwnFile(kitRoot, name) {
  return KIT_DIR_NAMES.map((d) => existing(path.join(kitRoot, d, name))).find(Boolean) || null;
}

/**
 * node_modules of the kit folder's own install (multi-repo mode), or null.
 * Present only when `<kit folder>/package.json` and `<kit folder>/node_modules` exist.
 */
function findKitNodeModules(kitRoot) {
  for (const d of KIT_DIR_NAMES) {
    const dir = path.join(kitRoot, d);
    if (existing(path.join(dir, "package.json")) && existing(path.join(dir, "node_modules"))) {
      return path.join(dir, "node_modules");
    }
  }
  return null;
}

function runTool(bin, args, cwd) {
  return spawnSync(bin, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
}

module.exports = { findTool, findKitFile, findKitOwnFile, findKitNodeModules, runTool };
