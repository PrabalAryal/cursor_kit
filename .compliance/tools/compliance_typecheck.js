#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type, security/detect-non-literal-fs-filename -- standalone CommonJS CLI; paths are under the working directory */
/**
 * Type check that fits the project. Runs against the current directory.
 *   Angular (declares @angular/core): tsc --noEmit -p on each of
 *     tsconfig.app.json and tsconfig.spec.json that exists.
 *   Other: tsc --noEmit -p tsconfig.json.
 * No .ts files: "NOT APPLICABLE", exit 0. .ts files but no tsconfig: fails.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", "bin"]);

function declaresAngular() {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(root, "package.json"), "utf8"),
    );
    return Boolean(
      (pkg.dependencies || {})["@angular/core"] ||
      (pkg.devDependencies || {})["@angular/core"],
    );
  } catch {
    return false;
  }
}

function hasTsFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((entry) => {
    if (entry.isDirectory())
      return (
        !SKIP_DIRS.has(entry.name) && hasTsFiles(path.join(dir, entry.name))
      );
    return entry.name.endsWith(".ts");
  });
}

function fail(message) {
  process.stderr.write(`compliance typecheck: ${message}\n`);
  process.exit(1);
}

if (!hasTsFiles(root)) {
  process.stdout.write("NOT APPLICABLE: no TypeScript files\n");
  process.exit(0);
}

const candidates = declaresAngular()
  ? ["tsconfig.app.json", "tsconfig.spec.json"]
  : ["tsconfig.json"];
const configs = candidates.filter((name) =>
  fs.existsSync(path.join(root, name)),
);
if (configs.length === 0) {
  fail(`TypeScript files exist but none of ${candidates.join(", ")} was found`);
}

// The project's own typescript first; else the kit folder's install.
const tscIn = (modules) => path.join(modules, "typescript", "bin", "tsc");
const tsc = [
  path.join(root, "node_modules"),
  path.join(__dirname, "..", "node_modules"),
]
  .map(tscIn)
  .find((candidate) => fs.existsSync(candidate));
if (!tsc)
  fail("typescript is not installed (npm install, or run the kit setup)");

for (const config of configs) {
  const run = spawnSync(process.execPath, [tsc, "--noEmit", "-p", config], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  if (run.status !== 0) process.exit(run.status === null ? 1 : run.status);
}
