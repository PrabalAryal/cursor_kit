#!/usr/bin/env node
/**
 * Single entry point for every kit check, from the project root:
 *   node .compliance/tools/run.js <check> [extra args...]
 * Checks (same names as the compliance:* npm scripts, without the prefix):
 *   typecheck build selftest lint format format:check test test:coverage
 *   depcruise audit audit:prod secrets semgrep tools:setup tools:verify
 *   report setup
 * Anything else is run as a tool: `run.js gitleaks detect ...`. `semgrep` with
 * extra arguments is also a tool call; bare `semgrep` is the check.
 * JS tools (eslint, prettier, vitest, depcruise) come from the project's own
 * node_modules when present, else from the kit folder's install.
 */
const nodeModule = process.getBuiltinModule("module");
const path = process.getBuiltinModule("path");
const { spawnSync } = process.getBuiltinModule("child_process");
const load = nodeModule.createRequire(__filename);
const { findTool } = load("../../.cursor/hooks/scripts/lib/tool_bins");

const root = process.cwd();
const kitDir = path.resolve(__dirname, "..");
const kitName = path.basename(kitDir);
const tools = path.join(kitDir, "tools");
const hooks = path.resolve(kitDir, "..", ".cursor", "hooks", "scripts");

const prettierHead = [
  "--config",
  `${kitName}/.prettierrc.json`,
  "--ignore-path",
  ".gitignore",
  "--ignore-path",
  `${kitName}/.prettierignore`,
];
const prettierTail = [
  ".",
  "!.cursor",
  "!.github",
  "!package-lock.json",
  "!**/*.md",
  "!**/*.mdc",
  "!**/*.yml",
  "!**/*.toml",
];
const vitestBase = [
  "run",
  "--config",
  `${kitName}/vitest.config.js`,
  "--project",
  "project",
];

const CHECKS = {
  typecheck: { script: path.join(tools, "compliance_typecheck.js"), args: [] },
  build: { script: path.join(tools, "compliance_build.js"), args: [] },
  selftest: { script: path.join(tools, "selftest.js"), args: [] },
  "tools:setup": { script: path.join(tools, "install.js"), args: [] },
  "tools:verify": { script: path.join(tools, "verify.js"), args: [] },
  report: {
    script: path.join(hooks, "compliance-check.js"),
    args: ["--report"],
  },
  setup: { script: path.join(kitDir, "setup.js"), args: [] },
  lint: {
    tool: "eslint",
    args: [
      "-c",
      `${kitName}/eslint.config.js`,
      "--no-error-on-unmatched-pattern",
      "{src,tests}/**/*.{ts,js}",
      `${kitName}/*.config.js`,
      `${kitName}/tests/**/*.js`,
      ".cursor/eslint/**/*.js",
    ],
  },
  format: {
    tool: "prettier",
    args: [...prettierHead, "--write", ...prettierTail],
  },
  "format:check": {
    tool: "prettier",
    args: [...prettierHead, "--check", ...prettierTail],
  },
  test: { tool: "vitest", args: vitestBase },
  "test:coverage": { tool: "vitest", args: [...vitestBase, "--coverage"] },
  depcruise: {
    tool: "depcruise",
    args: ["src", "--config", `${kitName}/.dependency-cruiser.cjs`],
  },
  audit: { npm: true, args: ["audit", "--audit-level=high"] },
  "audit:prod": {
    npm: true,
    args: ["audit", "--omit=dev", "--audit-level=high"],
  },
  secrets: {
    tool: "gitleaks",
    args: [
      "detect",
      "--no-git",
      "--no-banner",
      "--redact",
      "--exit-code",
      "1",
      "--source",
      ".",
      "--config",
      `${kitName}/.gitleaks.toml`,
    ],
  },
  semgrep: {
    tool: "semgrep",
    args: ["--error", "--config", `${kitName}/.semgrep.yml`, "."],
    noExtra: true,
  },
};

const name = process.argv[2];
const extra = process.argv.slice(3);
if (!name) {
  process.stderr.write(
    `usage: node ${kitName}/tools/run.js <check|tool> [args...]\nchecks: ${Object.keys(CHECKS).join(" ")}\n`,
  );
  process.exit(2);
}

const found = Object.hasOwn(CHECKS, name) ? CHECKS[name] : null;
const check =
  found && !(found.noExtra && extra.length > 0)
    ? found
    : { tool: name, args: [] };
const isWin = process.platform === "win32";

let command;
let shell = false;
if (check.script) {
  command = process.execPath;
} else if (check.npm) {
  command = "npm";
  shell = isWin;
} else {
  command = findTool(root, check.tool);
  if (!command) {
    process.stderr.write(
      `${check.tool} is not installed. Run node ${kitName}/setup.js (kit install) or node ${kitName}/tools/run.js tools:setup\n`,
    );
    process.exit(1);
  }
  shell = isWin && command.endsWith(".cmd");
}
const args = check.script
  ? [check.script, ...check.args, ...extra]
  : [...check.args, ...extra];

const result = spawnSync(command, args, {
  cwd: root,
  stdio: "inherit",
  windowsHide: true,
  shell,
});
if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
