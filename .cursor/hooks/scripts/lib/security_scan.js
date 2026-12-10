/**
 * Security and dependency compliance: "Scan for exposed secrets and
 * credentials", "Check dependencies for known vulnerabilities", "Detect
 * unsafe patterns ... Suggested tools: Gitleaks, npm audit, Semgrep."
 *
 * `patterns.js` (via `compliance_gate.js` / `dev_time_nudge_detect.js`)
 * already does cheap regex-based secret/SQL/auth-bypass detection on
 * every edit and every commit. This hook adds the named vendor tools on
 * top, scoped to files touched this turn, same collect-on-edit /
 * run-on-stop shape as `quality_check.js`. A tool that is not installed
 * or fails to start is reported as incomplete (never as a pass); a tool
 * switched off in hooks-config.json is reported as skipped.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { isHookEnabled, isToolEnabled } = require("./hook_toggle");
const { recordCheck } = require("./check_log");
const { findTool, findKitFile } = require("./tool_bins");
const { parseOnly, rejectOnly } = require("./only_arg");
const { planApps, stopDeadline, unattributedNote, appLabel } = require("./workspace");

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

function isHookInfrastructurePath(filePath) {
  const normalized = path.normalize(String(filePath || "")).replace(/\\/g, "/");
  return normalized.includes("/.cursor/hooks/") || normalized.endsWith("/.cursor/hooks");
}

function runAsync(bin, args, projectDir) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: projectDir, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => resolve({ error, stdout, stderr, status: null }));
    child.on("close", (status) => resolve({ stdout, stderr, status }));
  });
}

// Each runner returns { tool, output } on findings, { skipped: tool } when the
// tool is disabled, { incomplete: reason } when it is missing or did not run
// (so the evidence never claims a pass it did not earn), or null when clean.
async function runGitleaks({ appRoot, kitRoot }, files) {
  if (!isToolEnabled("gitleaks")) return { skipped: "gitleaks (disabled)" };
  const bin = findTool(kitRoot, "gitleaks", appRoot);
  if (!bin) return { incomplete: "gitleaks is not installed (npm run tools:setup)" };

  const configPath = findKitFile(kitRoot, ".gitleaks.toml");
  const existing = files.filter((f) => fs.existsSync(f));
  const results = await Promise.all(
    existing.map((file) => {
      const args = ["dir", file, "--no-banner", "--redact", "--exit-code", "1"];
      if (configPath) args.push("--config", configPath);
      return runAsync(bin, args, appRoot);
    }),
  );
  const outputs = [];
  for (const [i, result] of results.entries()) {
    if (result.error || result.status === null) {
      return { incomplete: "gitleaks failed to start" };
    }
    const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
    if (result.status !== 0 && output) outputs.push(`${existing[i]}\n${output}`);
  }
  return outputs.length > 0
    ? { tool: "gitleaks", output: outputs.join("\n") }
    : null;
}

function runSemgrep({ appRoot, kitRoot }, files) {
  if (!isToolEnabled("semgrep")) return { skipped: "semgrep (disabled)" };
  const bin = findTool(kitRoot, "semgrep", appRoot);
  if (!bin) return { incomplete: "semgrep/opengrep is not installed (npm run tools:setup)" };
  if (files.length === 0) return null;

  const configPath = findKitFile(kitRoot, ".semgrep.yml");
  const args = ["--quiet", "--error", "--config", configPath || "auto", ...files];
  const result = spawnSync(bin, args, { cwd: appRoot, encoding: "utf8", windowsHide: true });
  if (result.error || result.status === null) return { incomplete: "semgrep failed to start" };
  const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  return result.status !== 0 && output ? { tool: "semgrep", output } : null;
}

function runNpmAudit({ appRoot }, files) {
  if (!isToolEnabled("npm_audit")) return { skipped: "npm audit (disabled)" };
  const manifestChanged = files.some((f) => /(^|\/)package(-lock)?\.json$/.test(f));
  if (!manifestChanged) return null;

  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npmCmd, ["audit", "--audit-level=high"], {
    cwd: appRoot,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error || result.status === null) return { incomplete: "npm audit failed to start" };
  const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  return result.status !== 0 && output ? { tool: "npm audit", output } : null;
}

const RUNNERS = { gitleaks: runGitleaks, semgrep: runSemgrep, audit: runNpmAudit };

async function main() {
  const parsed = parseOnly(process.argv, Object.keys(RUNNERS));
  if (parsed.error) {
    rejectOnly(parsed.error);
    return;
  }
  if (!isHookEnabled("security_scan")) {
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

  const listPath = path.join(
    os.tmpdir(),
    `cursor-secscan-${input.conversation_id || "default"}.txt`,
  );

  if (input.hook_event_name === "afterFileEdit") {
    const filePath = input.file_path || "";
    if (filePath && !isHookInfrastructurePath(filePath)) {
      fs.appendFileSync(listPath, `${filePath}\n`);
    }
    reply({});
    return;
  }

  if (input.hook_event_name !== "stop" || input.status !== "completed" || !fs.existsSync(listPath)) {
    reply({});
    return;
  }

  const files = [
    ...new Set(fs.readFileSync(listPath, "utf8").split(/\r?\n/).filter(Boolean)),
  ].filter((filePath) => !isHookInfrastructurePath(filePath));
  if (files.length === 0) {
    reply({});
    return;
  }

  const projectDir = process.env.CURSOR_PROJECT_DIR || process.cwd();
  const conversationId = input.conversation_id || "default";
  const only = parsed.only;
  const selected = only ? [RUNNERS[only]] : Object.values(RUNNERS);
  const plan = planApps(files, projectDir);
  const deadline = stopDeadline();
  const results = [];
  const notChecked = [];
  // One group per app, sequential; runners inside a group stay parallel.
  for (const group of plan.groups) {
    const label = appLabel(plan, group.appRoot);
    if (deadline - Date.now() <= 0) {
      notChecked.push(label);
      continue;
    }
    const ctx = { appRoot: group.appRoot, kitRoot: plan.kitRoot };
    const groupResults = (
      await Promise.all(selected.map((runner) => runner(ctx, group.files)))
    ).filter(Boolean);
    for (const r of groupResults) {
      const tag = plan.layout === "multirepo" ? `[${label}] ` : "";
      if (r.incomplete) results.push({ incomplete: `${tag}${r.incomplete}` });
      else if (r.tool) results.push({ ...r, output: `${tag}${r.output}` });
      else results.push(r);
    }
  }
  if (notChecked.length > 0) {
    results.push({
      incomplete: `stop budget exhausted; apps not checked: ${notChecked.join(", ")}`,
    });
  }
  const note = unattributedNote(plan);
  if (plan.groups.length === 0) {
    reply(note ? { note } : {});
    return;
  }
  const skipped = [...new Set(results.filter((r) => r.skipped).map((r) => r.skipped))];
  const incomplete = results.filter((r) => r.incomplete).map((r) => r.incomplete);
  const findings = results.filter((r) => r.tool);

  if (findings.length === 0) {
    if (incomplete.length > 0) {
      reply({ incomplete: incomplete.join("; "), ...(note ? { note } : {}) });
      return;
    }
    recordCheck(conversationId, {
      check: only ? `security_scan:${only}` : "security_scan",
      result: skipped.length > 0 ? "skipped" : "pass",
      ...(skipped.length > 0 ? { skipped } : {}),
    });
    reply({
      ...(skipped.length > 0 ? { skipped: skipped.join("; ") } : {}),
      ...(note ? { note } : {}),
    });
    return;
  }

  recordCheck(conversationId, {
    check: only ? `security_scan:${only}` : "security_scan",
    result: "fail",
    tools: findings.map((f) => f.tool),
  });

  const message = findings
    .map((f) => `--- ${f.tool} ---\n${f.output.slice(0, 1500)}`)
    .join("\n\n");

  reply({
    followup_message: `Security/dependency scan found issue(s). Review before continuing.\n\n${message.slice(0, 4000)}`,
    ...(note ? { note } : {}),
  });
}

if (require.main === module) {
  main();
}
