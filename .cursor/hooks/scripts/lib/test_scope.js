/**
 * Which source files need a test, and what counts as one. Shared by the
 * turn-end related-tests step and the CI test-required gate. Paths are
 * repo-relative with any separator.
 */
const path = require("path");

// Suffixes (before .ts/.js) that carry no logic worth a spec of their own.
const EXCLUDED_SUFFIXES = [
  "module",
  "routes",
  "model",
  "types",
  "interface",
  "enum",
  "constants",
  "config",
];

const EXCLUDED_SUFFIX = new RegExp(`\\.(?:${EXCLUDED_SUFFIXES.join("|")})\\.(?:ts|js)$`);
const TEST_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

function norm(relPath) {
  return String(relPath || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

/** A changed file that counts as test evidence: *.spec.*, *.test.*, or under tests/. */
function isTestFile(relPath) {
  const file = norm(relPath);
  return TEST_FILE.test(file) || file.startsWith("tests/");
}

/** True for src/**\/*.{ts,js} that must be covered by a test. */
function requiresTest(relPath) {
  const file = norm(relPath);
  if (!/^src\/.+\.(?:ts|js)$/.test(file)) return false;
  if (isTestFile(file) || file.endsWith(".d.ts")) return false;
  if (EXCLUDED_SUFFIX.test(file)) return false;
  const base = path.posix.basename(file);
  if (base === "main.ts" || /^index\.(?:ts|js)$/.test(base)) return false;
  if (/^environment(?:\.[\w-]+)?\.(?:ts|js)$/.test(base)) return false;
  return !file.startsWith("src/environments/");
}

/** foo.service.ts -> [foo.service.spec.ts, foo.service.test.ts], same folder. */
function siblingTests(relPath) {
  const file = norm(relPath);
  const ext = path.posix.extname(file);
  const stem = file.slice(0, -ext.length);
  return [`${stem}.spec${ext}`, `${stem}.test${ext}`];
}

module.exports = { EXCLUDED_SUFFIXES, requiresTest, isTestFile, siblingTests };
