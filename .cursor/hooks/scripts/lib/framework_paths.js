const fs = require("fs");
const path = require("path");

/**
 * Paths that make up the compliance framework.
 */
const PROTECTED_MARKERS = [
  "/.cursor/hooks.json",
  "/.cursor/hooks/hooks.json",
  "/.cursor/hooks/hooks-config.json",
  "/.cursor/permissions.json",
  "/.cursor/hooks/scripts/",
  "/.cursor/rules/",
  "/.cursor/skills/global/",
  "/.github/workflows/",
  "/.github/CODEOWNERS",
  "/.gitleaks.toml",
  "/.semgrep.yml",
  "/.dependency-cruiser.cjs",
  "/.githooks/",
  "/tools/",
  "/coverage-baseline.json",
  "/compliance.profile.json",
  "/.cursor/eslint/",
  // The whole kit folder (configs, githooks, tools, tests, baseline, profile).
  "/.compliance/",
  // Not tracked by git, but an agent write here could hide diffs locally.
  "/.git/info/attributes",
];

/** Policy files matched by file name at any depth (Angular workspaces nest them). */
const PROTECTED_BASENAMES = [
  /^tsconfig(\.[\w-]+)?\.json$/,
  /^eslint\.config\.(js|mjs|cjs|ts|mts|cts)$/,
  /^vitest\.config\.(js|mjs|cjs|ts|mts|cts)$/,
  /^package\.json$/,
  /^angular\.json$/,
  /^\.semgrepignore$/,
  /^\.prettierignore$/,
  /^\.cursorignore$/,
  // `-diff`/`binary` attributes can make a diff hide added lines.
  /^\.gitattributes$/,
];

function normalize(filePath) {
  const n = String(filePath || "").replace(/\\/g, "/");
  return path.posix.normalize(n.startsWith("/") ? n : `/${n}`);
}

/** Markers that only count directly under the repo root (not `src/tools/`). */
const ROOT_ANCHORED_MARKERS = [
  "/tools/",
  "/.githooks/",
  "/.github/workflows/",
  "/.github/CODEOWNERS",
  "/coverage-baseline.json",
  "/compliance.profile.json",
  "/.cursor/eslint/",
  "/.compliance/",
];

function realOrSelf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** Path relative to `root` as "/x/y", or null when it is outside the root. */
function rootRelative(filePath, root) {
  const rootN = normalize(realOrSelf(root));
  const raw = String(filePath || "").replace(/\\/g, "/");
  const isAbs = raw.startsWith("/") || /^[A-Za-z]:\//.test(raw);
  const abs = normalize(realOrSelf(isAbs ? raw : path.join(root, raw)));
  const rel = path.posix.relative(rootN, abs);
  return rel === ".." || rel.startsWith("../") ? null : `/${rel}`;
}

/**
 * With `root`, the ROOT_ANCHORED_MARKERS match only under that root (paths are
 * normalized and realpath-resolved first). Without it every marker matches at
 * any depth, as before.
 */
function isProtectedFrameworkPath(filePath, root) {
  const n = normalize(filePath);
  if (n.includes("/node_modules/")) return false;
  if (n.includes("/.cursor/hooks/state/")) return false;
  // Downloaded scanner binaries, not policy.
  if (n.includes("/tools/bin/")) return false;
  // The agent is told to append corrections here, so it must not be "protected".
  if (n.endsWith("/.cursor/rules/custom/learned-preferences.mdc")) return false;
  if (n.includes("/.cursor/hooks/") && /\.(js|json)$/.test(n)) return true;
  const base = n.split("/").pop();
  if (PROTECTED_BASENAMES.some((pattern) => pattern.test(base))) return true;
  if (!root) return PROTECTED_MARKERS.some((marker) => n.includes(marker));
  const rel = rootRelative(filePath, root);
  return PROTECTED_MARKERS.some((marker) =>
    ROOT_ANCHORED_MARKERS.includes(marker)
      ? rel !== null && rel.startsWith(marker)
      : n.includes(marker),
  );
}

function hasFrameworkApproval(env, commitMessage) {
  if (env && env.COMPLIANCE_FRAMEWORK_OK === "1") return true;
  return /\bFramework-Edit:\s*approved\b/i.test(String(commitMessage || ""));
}

module.exports = {
  PROTECTED_MARKERS,
  PROTECTED_BASENAMES,
  isProtectedFrameworkPath,
  hasFrameworkApproval,
};
