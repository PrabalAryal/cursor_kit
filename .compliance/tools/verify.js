#!/usr/bin/env node
const fs = require("node:fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { findTool } = require("../../.cursor/hooks/scripts/lib/tool_bins");

// The project root is the working directory, not the kit folder.
const ROOT = process.cwd();

const TOOLS = [
  {
    name: "eslint",
    packageName: "eslint",
    binName: "eslint",
    args: ["--version"],
  },
  {
    name: "prettier",
    packageName: "prettier",
    binName: "prettier",
    args: ["--version"],
  },
  {
    name: "tsc",
    packageName: "typescript",
    binName: "tsc",
    args: ["--version"],
  },
  {
    name: "vitest",
    packageName: "vitest",
    binName: "vitest",
    args: ["--version"],
  },
  { name: "npm", args: ["audit", "--audit-level=high"], label: "npm_audit" },
  { name: "gitleaks", args: ["version"] },
  { name: "semgrep", args: ["--version"] },
  {
    name: "depcruise",
    packageName: "dependency-cruiser",
    binName: "depcruise",
    args: ["--version"],
    label: "dependency_cruiser",
  },
];

function packageBin(packageName, binName) {
  // The project's own install first; else the kit folder's.
  const packagePath = [
    path.join(ROOT, "node_modules"),
    path.join(__dirname, "..", "node_modules"),
  ]
    .map((modules) => path.join(modules, packageName, "package.json"))
    .find((candidate) => fs.existsSync(candidate));
  if (!packagePath) return null;

  const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  const bin =
    typeof packageJson.bin === "string"
      ? packageJson.bin
      : packageJson.bin && packageJson.bin[binName];
  return bin ? path.join(path.dirname(packagePath), bin) : null;
}

function npmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(
      path.dirname(process.execPath),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

let failed = 0;
for (const tool of TOOLS) {
  const label = tool.label || tool.name;
  const localBin =
    tool.packageName && packageBin(tool.packageName, tool.binName);
  const npmPath = tool.name === "npm" ? npmCli() : null;
  const externalBin =
    !tool.packageName && tool.name !== "npm" ? findTool(ROOT, tool.name) : null;
  const bin = localBin || npmPath || externalBin;
  if (!bin) {
    process.stdout.write(`${label}: MISSING\n`);
    failed += 1;
    continue;
  }
  const command = localBin || npmPath ? process.execPath : bin;
  const args = localBin || npmPath ? [bin, ...tool.args] : tool.args;
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
  const version = `${result.stdout || ""}${result.stderr || ""}`
    .trim()
    .split(/\r?\n/)[0];
  const ok = result.status === 0;
  if (!ok) {
    const reason = result.error
      ? result.error.message
      : `exit code ${result.status}`;
    process.stdout.write(`${label}: FAIL (${bin}; ${reason})\n`);
    failed += 1;
    continue;
  }
  process.stdout.write(`${label}: ${version} (${bin})\n`);
}

process.exit(failed === 0 ? 0 : 1);
