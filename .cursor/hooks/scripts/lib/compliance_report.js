/**
 * Compliance evidence report — "A compliance report should record the
 * result, timestamp, commit or build identifier, tool versions, failed
 * checks, exceptions, and approver where relevant."
 *
 * Runs last in the `stop` hook chain (after quality_check,
 * dependency_graph_check, security_scan have each already written their
 * pass/fail into the shared state file below) and writes one JSON record
 * per completed turn to `.cursor/hooks/state/compliance_reports/`. This is
 * evidence, not a gate — it never blocks the agent — so it can run
 * unconditionally at the end of the chain without caring whether earlier
 * hooks found problems.
 *
 * Other hooks that want to contribute a line to this report call
 * `recordCheck()` from here; none do yet because they already return their
 * findings directly to the agent via `followup_message`, which is the
 * compliance-relevant signal. This generator instead re-derives the
 * evidence record from facts that are already on disk or cheap to compute
 * (git state, tool versions, prior findings left behind in nudge state) so
 * it doesn't need every hook to be rewritten to also write here.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { isHookEnabled } = require("./hook_toggle");
const { loadChecks } = require("./check_log");
const { STATE_DIR } = require("./paths");
const { findTool } = require("./tool_bins");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function reply(payload) {
  process.stdout.write(JSON.stringify(payload));
}

function run(cmd, args, cwd) {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true });
  return result.status === 0 ? (result.stdout || "").trim() : null;
}

function toolVersion(cmd, args, cwd) {
  return run(cmd, args, cwd) || "not installed";
}

function versionOf(projectDir, name, args) {
  const bin = findTool(projectDir, name);
  if (!bin) return "not installed";
  return toolVersion(bin, args, projectDir);
}

function collectToolVersions(projectDir) {
  return {
    node: process.version,
    npm: toolVersion("npm", ["--version"], projectDir),
    eslint: versionOf(projectDir, "eslint", ["--version"]),
    prettier: versionOf(projectDir, "prettier", ["--version"]),
    typescript: versionOf(projectDir, "tsc", ["--version"]),
    vitest: versionOf(projectDir, "vitest", ["--version"]),
    gitleaks: versionOf(projectDir, "gitleaks", ["version"]),
    semgrep: versionOf(projectDir, "semgrep", ["--version"]),
    dependency_cruiser: versionOf(projectDir, "depcruise", ["--version"]),
  };
}

function collectGitState(projectDir) {
  return {
    commit: run("git", ["rev-parse", "HEAD"], projectDir) || "unknown",
    branch: run("git", ["rev-parse", "--abbrev-ref", "HEAD"], projectDir) || "unknown",
    dirty: (run("git", ["status", "--porcelain"], projectDir) || "").length > 0,
  };
}

function loadNudgeFindings(conversationId) {
  const stateFile = path.join(STATE_DIR, "dev_time_nudge", `${conversationId}.json`);
  if (!fs.existsSync(stateFile)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    return Array.isArray(data) ? data.map(String) : [];
  } catch {
    return [];
  }
}

async function main() {
  if (!isHookEnabled("compliance_report")) {
    reply({});
    return;
  }

  let input = {};
  try {
    input = JSON.parse((await readStdin()) || "{}");
  } catch {
    reply({});
    return;
  }

  if (input.hook_event_name !== "stop" || input.status !== "completed") {
    reply({});
    return;
  }

  const projectDir = process.env.CURSOR_PROJECT_DIR || process.cwd();
  const conversationId = input.conversation_id || "unknown";

  writeReport(projectDir, conversationId);
  reply({});
}

function writeReport(projectDir, conversationId) {
  const findings = loadNudgeFindings(conversationId);
  const checks = loadChecks(conversationId);
  const failed = checks.filter((c) => c.result === "fail");
  const skipped = checks.filter(
    (c) => c.result === "skipped" || c.result === "incomplete",
  );
  const report = {
    timestamp: new Date().toISOString(),
    conversation_id: conversationId,
    git: collectGitState(projectDir),
    tool_versions: collectToolVersions(projectDir),
    checks,
    open_findings: findings,
    // "incomplete" = nothing failed but a scanner did not actually run.
    result:
      failed.length > 0
        ? "fail"
        : findings.length > 0
          ? "warn"
          : skipped.length > 0
            ? "incomplete"
            : "pass",
    exceptions: [],
    approver: null,
  };

  try {
    const reportDir = path.join(STATE_DIR, "compliance_reports");
    fs.mkdirSync(reportDir, { recursive: true });
    const fileName = `${report.timestamp.replace(/[:.]/g, "-")}_${conversationId}.json`;
    const dest = path.join(reportDir, fileName);
    fs.writeFileSync(dest, JSON.stringify(report, null, 2));
    return dest;
  } catch {
    return null;
  }
}

function runCi() {
  const projectDir = process.env.CURSOR_PROJECT_DIR || process.cwd();
  const dest = writeReport(projectDir, "ci");
  if (dest) {
    process.stdout.write(`${dest}\n`);
  }
}

if (require.main === module) {
  if (process.argv.includes("--ci")) {
    runCi();
  } else {
    main();
  }
}

module.exports = { writeReport, collectToolVersions, collectGitState };
