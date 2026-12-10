#!/usr/bin/env node
/**
 * Lists every compliance:ignore and compliance:no-test waiver in tracked files of the cwd repo.
 * Exits 1 if any waiver is expired. Malformed and too-far waivers are listed
 * as "ignored by gate" (they suppress nothing) but do not fail the run.
 * CI runs the base branch's copy of this script against the PR checkout.
 */
const { spawnSync } = require("child_process");
const { parseWaiver } = require("./lib/waivers");

function collectWaivers(cwd, now = new Date()) {
  const result = spawnSync(
    "git",
    // --text: a `-diff` attribute must not hide a waiver from the report.
    [
      "grep", "-n", "--text", "--no-color",
      "-e", "compliance:ignore", "-e", "compliance:no-test",
    ],
    { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
  );
  // git grep: 0 = matches, 1 = no matches, anything else = error.
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`git grep failed: ${result.stderr || result.status}`);
  }
  return (result.stdout || "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => {
      const match = /^(.*?):(\d+):(.*)$/.exec(row);
      if (!match) return null;
      const waiver =
        parseWaiver(match[3], now) || parseWaiver(match[3], now, "no-test");
      return waiver ? { file: match[1], line: Number(match[2]), ...waiver } : null;
    })
    .filter(Boolean);
}

function report(waivers) {
  const label = {
    valid: "active",
    expired: "EXPIRED",
    malformed: "ignored by gate (malformed)",
    "too-far": "ignored by gate (expiry > 90 days)",
  };
  const lines = waivers.map(
    (w) =>
      `${(w.ticket || "-").padEnd(12)} ${(w.expires || "-").padEnd(10)} ${label[w.status].padEnd(34)} ${w.file}:${w.line}`,
  );
  return [
    `${"TICKET".padEnd(12)} ${"EXPIRES".padEnd(10)} ${"STATUS".padEnd(34)} LOCATION`,
    ...lines,
  ].join("\n");
}

function main() {
  let waivers;
  try {
    waivers = collectWaivers(process.cwd());
  } catch (error) {
    process.stderr.write(`${error.message}\nFailing closed.\n`);
    process.exit(2);
  }
  process.stdout.write(`${report(waivers)}\n`);
  const expired = waivers.filter((w) => w.status === "expired");
  if (expired.length > 0) {
    process.stderr.write(
      `${expired.length} expired compliance waiver(s). Renew the ticket/date or remove the waiver.\n`,
    );
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { collectWaivers, report };
