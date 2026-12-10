#!/usr/bin/env node
/**
 * Quality, security, format, and evidence checks.
 * Events: afterFileEdit, postToolUse, afterAgentResponse, stop, sessionEnd.
 * CLI: --ci | --pre-commit (delegates to the commit/CI gate).
 */
const fs = require("fs");
const os = require("os");
const { spawn, spawnSync } = require("child_process");
const path = require("path");
const { isHookEnabled } = require("./lib/hook_toggle");
const { recordCheck } = require("./lib/check_log");
const { CONFIG_PATH, CURSOR_HOOKS_JSON } = require("./lib/paths");

const LIB = path.join(__dirname, "lib");

// Per-edit tier: cheap bookkeeping only. Never killed early, because a
// dropped list append would silently drop a file from the turn-end checks.
const AFTER_EDIT = [
  "format_after_edit.js",
  "dev_time_nudge_detect.js",
  "quality_check.js",
  "dependency_graph_check.js",
  "security_scan.js",
  "protect_framework.js",
];

// Turn-end tier: all run in parallel. `list` names the changed-files list
// (cursor-<list>-<conversation>.txt) the check consumes.
const TURN_END_CHECKS = [
  { name: "dod_report", script: "dod_report_enforcer.js" },
  {
    name: "eslint",
    script: "quality_check.js",
    args: ["--only=eslint"],
    list: "eslint",
  },
  {
    name: "tsc",
    script: "quality_check.js",
    args: ["--only=tsc"],
    list: "eslint",
  },
  {
    name: "vitest",
    script: "quality_check.js",
    args: ["--only=vitest"],
    list: "eslint",
  },
  {
    name: "dependency_cruiser",
    script: "dependency_graph_check.js",
    list: "depcruise",
  },
  {
    name: "gitleaks",
    script: "security_scan.js",
    args: ["--only=gitleaks"],
    list: "secscan",
  },
  {
    name: "semgrep",
    script: "security_scan.js",
    args: ["--only=semgrep"],
    list: "secscan",
  },
  {
    name: "npm_audit",
    script: "security_scan.js",
    args: ["--only=audit"],
    list: "secscan",
  },
  {
    name: "protect_framework",
    script: "protect_framework.js",
    list: "framework",
  },
];

const DEFAULT_BUDGET_MS = 30000;
const MIN_BUDGET_MS = 15000;
const HOOK_TIMEOUT_MARGIN_MS = 10000;
const REPORT_RESERVE_MS = 5000;
const MAX_FOLLOWUP_CHARS = 12000;
const MAX_FAILURE_CHARS = 2000;
const MAX_INCOMPLETE_CHARS = 500;

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function run(script, payload, extraArgs) {
  const result = spawnSync(
    process.execPath,
    [path.join(LIB, script), ...(extraArgs || [])],
    {
      input: payload === null ? undefined : JSON.stringify(payload),
      encoding: "utf8",
      windowsHide: true,
      stdio: extraArgs && extraArgs.length ? "inherit" : undefined,
    },
  );
  if (extraArgs && extraArgs.length) {
    return { status: result.status };
  }
  try {
    return JSON.parse(result.stdout || "{}");
  } catch {
    return {};
  }
}

function write(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function killTree(child) {
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
      });
    } else {
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    // Already exited.
  }
}

/**
 * Runs one lib script asynchronously. Resolves with
 * { reply, status: "done" | "timeout" | "crashed", ms, detail }.
 * With `deadline` set, the whole process group is killed at that time.
 */
function runAsync(script, payload, { args = [], deadline, env } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [path.resolve(LIB, script), ...args],
      {
        // The deadline lets a script split the remaining budget across apps.
        env: {
          ...(env || process.env),
          ...(deadline !== undefined
            ? { COMPLIANCE_STOP_DEADLINE_MS: String(deadline) }
            : {}),
        },
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let timer = null;
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.on("error", () => {});
    if (deadline !== undefined) {
      timer = setTimeout(
        () => {
          timedOut = true;
          killTree(child);
        },
        Math.max(0, deadline - Date.now()),
      );
    }
    const finish = (code, error) => {
      if (timer) clearTimeout(timer);
      const ms = Date.now() - started;
      if (timedOut) return resolve({ status: "timeout", ms, reply: {} });
      let reply = null;
      try {
        reply = JSON.parse(stdout || "{}");
      } catch {
        reply = null;
      }
      if (error || code !== 0 || !reply || typeof reply !== "object") {
        const detail = String(error ? error.message : stderr || stdout)
          .trim()
          .slice(0, 300);
        return resolve({ status: "crashed", ms, reply: {}, detail });
      }
      resolve({ status: "done", ms, reply });
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code));
    child.stdin.end(payload === null ? "" : JSON.stringify(payload));
  });
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) || {};
  } catch {
    return {};
  }
}

function stopHookTimeoutSeconds() {
  const entries = (readJsonFile(CURSOR_HOOKS_JSON).hooks || {}).stop || [];
  const entry = entries.find((e) =>
    /compliance-check\.js/.test(String(e.command || "")),
  );
  return entry && Number(entry.timeout) > 0 ? Number(entry.timeout) : null;
}

/**
 * Stop budget: COMPLIANCE_STOP_BUDGET_MS (tests), else budgets.stop_ms in the
 * tracked hooks-config.json, else 30000. Raised to MIN_BUDGET_MS, then capped
 * at the stop hook timeout minus a margin so Cursor never kills the run first.
 */
function resolveBudget({ env = process.env, config, hookTimeoutS } = {}) {
  const cfg = config === undefined ? readJsonFile(CONFIG_PATH) : config;
  const candidates = [
    Number(env.COMPLIANCE_STOP_BUDGET_MS),
    Number(((cfg || {}).budgets || {}).stop_ms),
  ];
  const raw = candidates.find((n) => Number.isFinite(n) && n > 0);
  let ms = Math.max(MIN_BUDGET_MS, raw || DEFAULT_BUDGET_MS);
  const notes = [];
  const timeoutS =
    hookTimeoutS === undefined ? stopHookTimeoutSeconds() : hookTimeoutS;
  if (timeoutS) {
    const cap = timeoutS * 1000 - HOOK_TIMEOUT_MARGIN_MS;
    if (ms > cap) {
      ms = Math.max(cap, 1000);
      if (cap < MIN_BUDGET_MS) {
        notes.push(
          `Turn-end budget is ${ms} ms, below the ${MIN_BUDGET_MS} ms minimum, because the stop hook timeout is ${timeoutS}s. Raise the stop timeout in .cursor/hooks/hooks.json.`,
        );
      }
    }
  }
  return { ms, notes };
}

function listPath(list, conversationId) {
  return path.join(os.tmpdir(), `cursor-${list}-${conversationId}.txt`);
}

function inflightPath(conversationId) {
  return path.join(
    os.tmpdir(),
    `cursor-turnend-${String(conversationId).replace(/[^\w-]/g, "_")}.inflight`,
  );
}

function fileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** Drops the first `bytes` of a list, keeping anything appended since. */
function trimList(filePath, bytes) {
  if (bytes <= 0) return;
  try {
    const rest = fs.readFileSync(filePath).subarray(bytes);
    if (rest.length === 0) fs.unlinkSync(filePath);
    else fs.writeFileSync(filePath, rest);
  } catch {
    // List already gone.
  }
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function classifyResult(check, run) {
  const base = { name: check.name, ms: run.ms };
  if (run.status === "skipped") {
    return { ...base, outcome: "skipped", detail: "disabled" };
  }
  if (run.status === "timeout") {
    return {
      ...base,
      outcome: "incomplete",
      detail: `TIMEOUT at ${seconds(run.ms)}`,
    };
  }
  if (run.status === "crashed") {
    return {
      ...base,
      outcome: "incomplete",
      detail: `check crashed: ${run.detail || "no output"}`,
    };
  }
  if (run.reply.followup_message) {
    return {
      ...base,
      outcome: "fail",
      detail: `${run.reply.followup_message}${run.reply.note ? `\n(${run.reply.note})` : ""}`,
    };
  }
  if (run.reply.incomplete) {
    return {
      ...base,
      outcome: "incomplete",
      detail: `${run.reply.incomplete}${run.reply.note ? ` (${run.reply.note})` : ""}`,
    };
  }
  if (run.reply.skipped) {
    return { ...base, outcome: "skipped", detail: String(run.reply.skipped) };
  }
  return {
    ...base,
    outcome: "ok",
    ...(run.reply.note ? { note: String(run.reply.note) } : {}),
  };
}

function clip(text, max) {
  const value = String(text);
  return value.length > max ? `${value.slice(0, max - 14)}…[truncated]` : value;
}

/**
 * Everything except failure details is bounded (INCOMPLETE entries, notes,
 * skipped and ok lists), so it is always included in full. Failure details
 * only share the room that is left, so they can never push INCOMPLETE out.
 */
function formatFollowup(results, notes, budgetMs, elapsedMs) {
  const failed = results.filter((r) => r.outcome === "fail");
  const incomplete = results.filter((r) => r.outcome === "incomplete");
  const skipped = results.filter((r) => r.outcome === "skipped");
  const ok = results.filter((r) => r.outcome === "ok");
  const header = `Turn-end compliance checks (budget ${seconds(budgetMs)}, elapsed ${seconds(elapsedMs)}):`;

  const incompleteBlock =
    incomplete.length > 0 || notes.length > 0
      ? "INCOMPLETE — these checks did not finish and are NOT a pass. Do not retry or work around them; tell the user which checks did not run. Their changed-file lists are kept and re-checked at the next turn end.\n" +
        [
          ...incomplete.map(
            (r) =>
              `- ${r.name} (${seconds(r.ms)}): ${clip(r.detail, MAX_INCOMPLETE_CHARS)}`,
          ),
          ...notes.map((n) => `- ${clip(n, MAX_INCOMPLETE_CHARS)}`),
        ].join("\n")
      : "";
  const skippedBlock =
    skipped.length > 0
      ? "Not run, switched off in hooks-config.json:\n" +
        skipped.map((r) => `- ${r.name}: skipped (disabled)`).join("\n")
      : "";
  const okBlock =
    ok.length > 0
      ? "Finished without findings (includes checks with nothing to check this turn):\n" +
        ok
          .map(
            (r) =>
              `- ${r.name} (${seconds(r.ms)})${r.note ? `: ${clip(r.note, MAX_INCOMPLETE_CHARS)}` : ""}`,
          )
          .join("\n")
      : "";
  const fixed = [incompleteBlock, skippedBlock, okBlock].filter(Boolean);

  const prefixes = failed.map((r) => `FAIL ${r.name} (${seconds(r.ms)}):\n`);
  const used =
    header.length +
    fixed.reduce((sum, block) => sum + block.length, 0) +
    prefixes.reduce((sum, prefix) => sum + prefix.length, 0) +
    2 * (fixed.length + failed.length);
  const perFailure =
    failed.length > 0
      ? Math.min(
          MAX_FAILURE_CHARS,
          Math.max(
            100,
            Math.floor((MAX_FOLLOWUP_CHARS - used) / failed.length),
          ),
        )
      : 0;
  const failureBlocks = failed.map(
    (r, i) => `${prefixes[i]}${clip(r.detail, perFailure)}`,
  );
  return [header, ...failureBlocks, ...fixed].join("\n\n");
}

/**
 * Turn-end orchestrator. Lists are trimmed only after every check that
 * consumes them finished; anything incomplete keeps its list for next time.
 */
async function runStopChecks(payload, options = {}) {
  if (payload.status !== "completed") return {};
  const conversationId = payload.conversation_id || "default";
  const checks = options.checks || TURN_END_CHECKS;
  const reserveMs =
    options.reportReserveMs === undefined
      ? REPORT_RESERVE_MS
      : options.reportReserveMs;
  const budget =
    options.budgetMs === undefined
      ? resolveBudget({ env: options.env || process.env })
      : { ms: options.budgetMs, notes: [] };
  const notes = [...budget.notes];
  const started = Date.now();

  const marker = inflightPath(conversationId);
  if (fs.existsSync(marker)) {
    notes.push(
      "The previous turn-end check was killed before finishing; its results were never reported.",
    );
  }
  fs.writeFileSync(
    marker,
    JSON.stringify({ started: new Date(started).toISOString() }),
  );

  const lists = [...new Set(checks.map((c) => c.list).filter(Boolean))];
  const snapshot = Object.fromEntries(
    lists.map((list) => [list, fileSize(listPath(list, conversationId))]),
  );

  const deadline = started + Math.max(1000, budget.ms - reserveMs);
  // A hook switched off in hooks-config.json is not started and is reported
  // as "skipped (disabled)", never as a finished check.
  const isEnabled = options.isEnabled || isHookEnabled;
  const runs = await Promise.all(
    checks.map((check) =>
      isEnabled(path.basename(check.script, ".js"))
        ? runAsync(check.script, payload, {
            args: check.args,
            deadline,
            env: options.env,
          })
        : Promise.resolve({ status: "skipped", ms: 0, reply: {} }),
    ),
  );
  const results = checks.map((check, i) => classifyResult(check, runs[i]));

  for (const list of lists) {
    const unfinished = checks.some(
      (c, i) => c.list === list && results[i].outcome === "incomplete",
    );
    if (!unfinished) trimList(listPath(list, conversationId), snapshot[list]);
  }

  for (const r of results.filter((x) => x.outcome === "incomplete")) {
    recordCheck(conversationId, {
      check: r.name,
      result: "incomplete",
      reason: r.detail,
      duration_ms: r.ms,
    });
  }
  const elapsedMs = Date.now() - started;
  recordCheck(conversationId, {
    check: "turn_end",
    budget_ms: budget.ms,
    elapsed_ms: elapsedMs,
    durations_ms: Object.fromEntries(results.map((r) => [r.name, r.ms])),
    outcomes: Object.fromEntries(results.map((r) => [r.name, r.outcome])),
  });

  if (options.report !== false) {
    const report = await runAsync("compliance_report.js", payload, {
      deadline: Math.max(Date.now() + 1000, started + budget.ms),
      env: options.env,
    });
    if (report.status !== "done") {
      notes.push(`Evidence report did not finish (${report.status}).`);
    }
  }

  try {
    fs.unlinkSync(marker);
  } catch {
    // Already removed.
  }

  const failed = results.some((r) => r.outcome === "fail");
  const incomplete =
    notes.length > 0 || results.some((r) => r.outcome === "incomplete");
  if (!failed && !incomplete) return {};
  // Incomplete-only results are reported once per user turn, never looped on.
  if (!failed && Number(payload.loop_count || 0) >= 1) return {};
  return {
    followup_message: formatFollowup(
      results,
      notes,
      budget.ms,
      Date.now() - started,
    ),
  };
}

/**
 * Never lets an orchestrator failure turn into empty output (a silent pass).
 * A crash is always reported, even at loop_count >= 1; Cursor's loop_limit
 * still caps how many followups can follow.
 */
async function runStop(payload, options = {}) {
  try {
    return await runStopChecks(payload, options);
  } catch (error) {
    const reason = clip(
      error && error.message ? error.message : String(error),
      MAX_INCOMPLETE_CHARS,
    );
    const conversationId = (payload && payload.conversation_id) || "default";
    try {
      fs.unlinkSync(inflightPath(conversationId));
    } catch {
      // No marker to remove.
    }
    recordCheck(conversationId, {
      check: "turn_end",
      result: "incomplete",
      reason: `orchestrator crashed: ${reason}`,
    });
    return {
      followup_message: `INCOMPLETE — turn-end orchestrator crashed: ${reason}, NOT a pass. Treat every turn-end check as not run, do not retry or work around it, and tell the user.`,
    };
  }
}

async function main() {
  const cli = process.argv.slice(2);
  if (cli.includes("--ci") || cli.includes("--pre-commit")) {
    const result = spawnSync(
      process.execPath,
      [path.join(LIB, "compliance_gate.js"), ...cli],
      { stdio: "inherit", windowsHide: true },
    );
    process.exit(result.status === null ? 1 : result.status);
  }
  if (cli.includes("--report")) {
    const result = spawnSync(
      process.execPath,
      [path.join(LIB, "compliance_report.js"), "--ci"],
      { stdio: "inherit", windowsHide: true },
    );
    process.exit(result.status === null ? 1 : result.status);
  }

  if (!isHookEnabled("compliance-check")) {
    write({});
    return;
  }

  let payload = {};
  try {
    payload = JSON.parse((await readStdin()) || "{}") || {};
  } catch {
    payload = {};
  }

  const event = payload.hook_event_name;

  if (event === "afterFileEdit") {
    await Promise.all(AFTER_EDIT.map((script) => runAsync(script, payload)));
    write({});
    return;
  }

  if (event === "postToolUse") {
    write(run("dev_time_nudge_emit.js", payload));
    return;
  }

  if (event === "afterAgentResponse") {
    write(run("dod_report_capture.js", payload));
    return;
  }

  if (event === "sessionEnd") {
    write(run("session_cleanup.js", payload));
    return;
  }

  if (event === "stop") {
    write(await runStop(payload));
    return;
  }

  write({});
}

if (require.main === module) {
  main();
}

module.exports = { runStop, resolveBudget, TURN_END_CHECKS };
