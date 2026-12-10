#!/usr/bin/env node
/**
 * Coverage ratchet: coverage/coverage-summary.json may never fall below the
 * tracked .compliance/coverage-baseline.json (lines, statements, functions, branches).
 *
 *   node coverage-ratchet.js           check, exit 1 on a drop
 *   node coverage-ratchet.js --update  raise the baseline; refuses to lower it
 *
 * Runs against the current working directory (the repo root).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const METRICS = ["lines", "statements", "functions", "branches"];
const TOLERANCE = 0.01; // percentage points
const root = process.cwd();
const summaryPath = path.join(root, "coverage", "coverage-summary.json");
// Kit location first; a legacy root baseline is used only until it is migrated.
const kitBaseline = path.join(root, ".compliance", "coverage-baseline.json");
const legacyBaseline = path.join(root, "coverage-baseline.json");
const baselinePath =
  !fs.existsSync(kitBaseline) && fs.existsSync(legacyBaseline) ? legacyBaseline : kitBaseline;

function fail(message) {
  process.stderr.write(`coverage ratchet: ${message}\n`);
  process.exit(1);
}

function readJson(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { missing: true, error };
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return fail(`${label} is not valid JSON`);
  }
}

function hasSrcFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return hasSrcFiles(full);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|test|d)\.ts$/.test(entry.name);
  });
}

function validPct(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

const summary = readJson(summaryPath, "coverage-summary.json");
const coveredFiles = summary.missing
  ? 0
  : Object.keys(summary.value || {}).filter((key) => key !== "total").length;

if (coveredFiles === 0) {
  if (!hasSrcFiles(path.join(root, "src"))) {
    process.stdout.write("ratchet not applicable: no src files\n");
    process.exit(0);
  }
  fail(
    summary.missing
      ? "src files exist but coverage/coverage-summary.json is missing; run npm run test:coverage"
      : "src files exist but none are covered; the summary lists no files",
  );
}

const current = {};
for (const metric of METRICS) {
  const pct = summary.value.total && summary.value.total[metric] && summary.value.total[metric].pct;
  if (!validPct(pct)) fail(`coverage-summary.json has no valid total.${metric}.pct`);
  current[metric] = pct;
}

const baselineFile = readJson(baselinePath, "coverage-baseline.json");
const update = process.argv.includes("--update");

if (baselineFile.missing) {
  if (!update) fail("no .compliance/coverage-baseline.json; run --update to create the baseline");
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
  process.stdout.write(`coverage ratchet: baseline created ${JSON.stringify(current)}\n`);
  process.exit(0);
}

const baseline = baselineFile.value || {};
for (const metric of METRICS) {
  if (!validPct(baseline[metric])) fail(`coverage-baseline.json has no valid ${metric}`);
}

const drops = METRICS.filter((metric) => current[metric] < baseline[metric] - TOLERANCE).map(
  (metric) => `${metric} ${current[metric]}% < baseline ${baseline[metric]}%`,
);

if (drops.length > 0) {
  fail(`${update ? "refusing to lower the baseline: " : "coverage dropped: "}${drops.join("; ")}`);
}
if (!update) {
  process.stdout.write("coverage ratchet: ok\n");
  process.exit(0);
}

// Never lower: a metric inside the tolerance keeps its old value.
const next = {};
for (const metric of METRICS) next[metric] = Math.max(baseline[metric], current[metric]);
fs.writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
process.stdout.write(`coverage ratchet: baseline updated ${JSON.stringify(next)}\n`);
