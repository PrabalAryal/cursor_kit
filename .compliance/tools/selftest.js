#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- standalone CommonJS CLI */
/**
 * Runs the kit's own tests (the Vitest "kit" project in .compliance/tests).
 * Runs against the current directory, which is the project root. A copy of the
 * kit without .compliance/tests prints "NOT APPLICABLE" and exits 0.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = process.cwd();

if (!fs.existsSync(path.join(root, ".compliance", "tests"))) {
  process.stdout.write("NOT APPLICABLE: no kit tests\n");
  process.exit(0);
}

// The project's own vitest first; else the kit folder's install.
const vitest = [
  path.join(root, "node_modules"),
  path.join(__dirname, "..", "node_modules"),
]
  .map((modules) => path.join(modules, "vitest", "vitest.mjs"))
  .find((candidate) => fs.existsSync(candidate));
if (!vitest) {
  process.stderr.write(
    "compliance selftest: vitest is not installed (npm install, or run the kit setup)\n",
  );
  process.exit(1);
}

const run = spawnSync(
  process.execPath,
  [
    vitest,
    "run",
    "--config",
    ".compliance/vitest.config.js",
    "--project",
    "kit",
    ...process.argv.slice(2),
  ],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
process.exit(run.status === null ? 1 : run.status);
