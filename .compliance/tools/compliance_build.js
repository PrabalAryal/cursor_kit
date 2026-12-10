#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type -- standalone CommonJS CLI; paths are under the working directory */
/**
 * One build that fits the project. Runs against the current directory.
 *   Angular (declares @angular/core in package.json): a single `ng build`.
 *   Other: the project's own `build` script. No script: NOT APPLICABLE.
 *   A build script that calls `ng` without Angular declared: NOT APPLICABLE.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = process.cwd();
const callsNg = (script) => script.split(/[\s;&|()]+/).includes("ng");

let pkg = {};
try {
  pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
} catch {
  pkg = {};
}
const declared = (name) =>
  Boolean((pkg.dependencies || {})[name] || (pkg.devDependencies || {})[name]);

function exit(run) {
  if (run.error) {
    process.stderr.write(`compliance build: ${run.error.message}\n`);
    process.exit(1);
  }
  process.exit(run.status === null ? 1 : run.status);
}

if (declared("@angular/core")) {
  const ng = path.join(root, "node_modules", "@angular", "cli", "bin", "ng.js");
  if (!fs.existsSync(ng)) {
    process.stderr.write(
      "compliance build: @angular/cli is not installed (npm install)\n",
    );
    process.exit(1);
  }
  exit(
    spawnSync(process.execPath, [ng, "build"], {
      cwd: root,
      stdio: "inherit",
      windowsHide: true,
    }),
  );
}

const script = (pkg.scripts || {}).build;
if (!script) {
  process.stdout.write("NOT APPLICABLE: no build script\n");
  process.exit(0);
}
if (callsNg(script)) {
  process.stdout.write(
    "NOT APPLICABLE: build script needs Angular, which this project does not declare\n",
  );
  process.exit(0);
}

exit(
  spawnSync("npm", ["run", "build"], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    shell: process.platform === "win32",
  }),
);
