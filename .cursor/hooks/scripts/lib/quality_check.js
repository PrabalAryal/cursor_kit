const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { isHookEnabled, isToolEnabled } = require("./hook_toggle");
const {
  classifyEslintJson,
  formatQualityFollowup,
} = require("./error_policy");
const { recordCheck } = require("./check_log");
const { parseOnly, rejectOnly } = require("./only_arg");
const { requiresTest } = require("./test_scope");
const { findFileWaiver } = require("./waivers");
const { findKitOwnFile, findKitNodeModules } = require("./tool_bins");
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
  return (
    normalized.includes("/.cursor/hooks/") ||
    normalized.endsWith("/.cursor/hooks")
  );
}

/** Runner for one tool inside a single node_modules folder, or null. */
function runnerIn(nodeModules, jsPath, binNames) {
  const js = path.join(nodeModules, ...jsPath);
  if (fs.existsSync(js)) return { argv: [process.execPath, js], shell: false };
  for (const name of binNames) {
    const candidate = path.join(nodeModules, ".bin", name);
    if (fs.existsSync(candidate)) {
      return { argv: [candidate], shell: process.platform === "win32" };
    }
  }
  return null;
}

/**
 * The app's own install first; else the kit folder's (multi-repo). `source`
 * says which one was used: "app" or "kit".
 */
function findRunner(appRoot, kitRoot, jsPath, binNames) {
  const local = runnerIn(path.join(appRoot, "node_modules"), jsPath, binNames);
  if (local) return { ...local, source: "app" };
  const kitModules = kitRoot && findKitNodeModules(kitRoot);
  const kit = kitModules && runnerIn(kitModules, jsPath, binNames);
  return kit ? { ...kit, source: "kit", where: kitModules } : null;
}

function findEslintRunner(appRoot, kitRoot) {
  return findRunner(appRoot, kitRoot, ["eslint", "bin", "eslint.js"], ["eslint", "eslint.cmd"]);
}

function findTscRunner(appRoot, kitRoot) {
  return findRunner(appRoot, kitRoot, ["typescript", "lib", "tsc.js"], ["tsc", "tsc.cmd"]);
}

function findVitestRunner(appRoot, kitRoot) {
  return findRunner(appRoot, kitRoot, ["vitest", "vitest.mjs"], ["vitest", "vitest.cmd"]);
}

/** "eslint: kit install (<path>)" when the kit's install was used, else null. */
function runnerNote(tool, runner, kitRoot) {
  return runner.source === "kit"
    ? `${tool}: kit install (${path.relative(kitRoot, runner.where) || runner.where})`
    : null;
}

/** `-c <kitRoot>/.compliance/eslint.config.js` (absolute) when it exists; else ESLint's own lookup. */
function eslintConfigArgs(kitRoot) {
  const config = findKitOwnFile(kitRoot, "eslint.config.js");
  return config ? ["-c", config] : [];
}

/** Vitest flags that select the project's own tests (never the kit's self-tests). */
function vitestProjectArgs(kitRoot) {
  const config = findKitOwnFile(kitRoot, "vitest.config.js");
  return config ? ["--config", config, "--project", "project"] : [];
}

function runTool(runner, args, projectDir) {
  const [cmd, ...baseArgs] = runner.argv;
  return spawnSync(cmd, [...baseArgs, ...args], {
    cwd: projectDir,
    encoding: "utf8",
    windowsHide: true,
    shell: runner.shell,
  });
}

function runToolAsync(runner, args, projectDir, timeout) {
  const [cmd, ...baseArgs] = runner.argv;
  return new Promise((resolve) => {
    const child = spawn(cmd, [...baseArgs, ...args], {
      cwd: projectDir,
      windowsHide: true,
      shell: runner.shell,
      ...(timeout ? { timeout } : {}),
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => resolve({ error, stdout, stderr, status: null }));
    child.on("close", (status, signal) => resolve({ stdout, stderr, status, signal }));
  });
}

const VITEST_MIN_NODE = [20, 12];

function nodeSupportsVitest(version) {
  const [major, minor] = String(version || "")
    .replace(/^v/, "")
    .split(".")
    .map(Number);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  const [needMajor, needMinor] = VITEST_MIN_NODE;
  return major > needMajor || (major === needMajor && minor >= needMinor);
}

/** Non-zero exit without a test summary means Vitest never ran the tests. */
function isVitestStartupFailure(status, output) {
  return (
    /Startup Error/i.test(output) ||
    (status !== 0 && !/Test Files\s/.test(output))
  );
}

/**
 * tsconfig(s) to type-check, looked up in projectDir only (tsc itself would
 * walk up into parent directories). Angular: app + spec configs if present.
 */
function pickTsConfigs(projectDir) {
  const split = ["tsconfig.app.json", "tsconfig.spec.json"]
    .map((name) => path.join(projectDir, name))
    .filter((file) => fs.existsSync(file));
  if (split.length > 0) return split;
  const root = path.join(projectDir, "tsconfig.json");
  return fs.existsSync(root) ? [root] : [];
}

function isSolutionStyleConfig(configPath) {
  const text = fs.readFileSync(configPath, "utf8");
  return /"files"\s*:\s*\[\s*\]/.test(text) && !/"include"\s*:/.test(text);
}

function tsBuildInfoPath(projectDir, configPath) {
  const key = crypto
    .createHash("sha256")
    .update(path.resolve(configPath))
    .digest("hex")
    .slice(0, 16);
  return path.join(
    projectDir,
    "node_modules",
    ".cache",
    "compliance-kit",
    `${path.basename(configPath, ".json")}-${key}.tsbuildinfo`,
  );
}

async function main() {
  const parsed = parseOnly(process.argv, ["eslint", "tsc", "vitest"]);
  if (parsed.error) {
    rejectOnly(parsed.error);
    return;
  }
  if (!isHookEnabled("quality_check")) {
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

  const conversationId = input.conversation_id || "default";
  const listPath = path.join(os.tmpdir(), `cursor-eslint-${conversationId}.txt`);

  if (input.hook_event_name === "afterFileEdit") {
    const filePath = input.file_path || "";
    if (
      /\.(?:[cm]?js|jsx|ts|tsx)$/i.test(filePath) &&
      !isHookInfrastructurePath(filePath)
    ) {
      fs.appendFileSync(listPath, `${filePath}\n`);
    }
    reply({});
    return;
  }

  if (
    input.hook_event_name !== "stop" ||
    input.status !== "completed" ||
    !fs.existsSync(listPath)
  ) {
    reply({});
    return;
  }

  const files = [
    ...new Set(
      fs.readFileSync(listPath, "utf8").split(/\r?\n/).filter(Boolean),
    ),
  ].filter((filePath) => !isHookInfrastructurePath(filePath));
  if (files.length === 0) {
    reply({});
    return;
  }

  const projectDir = process.env.CURSOR_PROJECT_DIR || process.cwd();
  const plan = planApps(files, projectDir);
  const checks = { eslint: checkEslint, tsc: checkTsc, vitest: checkVitest };
  const selected = parsed.only ? [checks[parsed.only]] : Object.values(checks);
  const unattributed = unattributedNote(plan);
  const deadline = stopDeadline();
  const toolNotes = [];
  const withNotes = (result) => {
    const note = [unattributed, ...toolNotes].filter(Boolean).join("; ");
    return note ? { ...result, note } : result;
  };
  for (const check of selected) {
    const { notes, ...result } = await runGroups(check, plan, conversationId, deadline);
    toolNotes.push(...(notes || []));
    if (result.followup_message || result.incomplete) {
      reply(withNotes(result));
      return;
    }
  }
  reply(withNotes({}));
}

/**
 * Runs one check once per app group, sequentially, inside the stop budget.
 * A single group (monorepo) returns the check's own result unchanged.
 */
async function runGroups(check, plan, conversationId, deadline) {
  const ctx = (group) => ({ appRoot: group.appRoot, kitRoot: plan.kitRoot });
  if (plan.layout === "single") {
    const [group] = plan.groups;
    return check(group.files, ctx(group), conversationId);
  }
  const followups = [];
  const incomplete = [];
  const notChecked = [];
  const notes = [];
  for (const group of plan.groups) {
    const label = appLabel(plan, group.appRoot);
    if (deadline - Date.now() <= 0) {
      notChecked.push(label);
      continue;
    }
    const result = await check(group.files, ctx(group), conversationId, deadline);
    for (const n of result.notes || []) notes.push(`[${label}] ${n}`);
    if (result.followup_message) followups.push(`[${label}]\n${result.followup_message}`);
    if (result.incomplete) incomplete.push(`${label}: ${result.incomplete}`);
  }
  if (notChecked.length > 0) {
    incomplete.push(`stop budget exhausted; apps not checked: ${notChecked.join(", ")}`);
  }
  const out = notes.length > 0 ? { notes } : {};
  if (followups.length > 0) {
    out.followup_message = [...followups, ...incomplete.map((m) => `INCOMPLETE ${m}`)].join("\n\n");
  } else if (incomplete.length > 0) {
    out.incomplete = incomplete.join("; ");
  }
  return out;
}

function checkEslint(files, { appRoot, kitRoot }, conversationId) {
  if (!isToolEnabled("eslint")) return { skipped: "eslint disabled in hooks-config.json" };
  const eslintRunner = findEslintRunner(appRoot, kitRoot);
  if (!eslintRunner) return { incomplete: "eslint is not installed in the app or the kit folder" };
  const notes = [runnerNote("eslint", eslintRunner, kitRoot)].filter(Boolean);

  const lintResult = runTool(
    eslintRunner,
    [
      ...eslintConfigArgs(kitRoot),
      "--format",
      "json",
      "--max-warnings=0",
      "--no-error-on-unmatched-pattern",
      "--no-warn-ignored",
      ...files,
    ],
    appRoot,
  );
  const lintOutput = `${lintResult.stdout || ""}\n${lintResult.stderr || ""}`.trim();
  const classified = classifyEslintJson(lintResult.stdout || "");
  if (lintResult.error || classified.parseError) {
    return { incomplete: `eslint did not produce a result: ${lintOutput.slice(0, 300)}` };
  }
  if (classified.confirm.length > 0 || classified.explain.length > 0) {
    recordCheck(conversationId, {
      check: "eslint",
      result: "fail",
      confirm: classified.confirm.length,
      explain: classified.explain.length,
      ...(notes.length > 0 ? { via: "kit" } : {}),
    });
    return { followup_message: formatQualityFollowup(classified), notes };
  }
  recordCheck(conversationId, { check: "eslint", result: "pass", ...(notes.length > 0 ? { via: "kit" } : {}) });
  return { notes };
}

async function checkTsc(files, { appRoot: projectDir, kitRoot }, conversationId) {
  if (!files.some((filePath) => /\.tsx?$/i.test(filePath))) return {};
  if (!isToolEnabled("tsc")) return { skipped: "tsc disabled in hooks-config.json" };
  const tscRunner = findTscRunner(projectDir, kitRoot);
  if (!tscRunner) return { incomplete: "typescript is not installed in the app or the kit folder" };
  const notes = [runnerNote("tsc", tscRunner, kitRoot)].filter(Boolean);
  const configs = pickTsConfigs(projectDir);
  if (configs.length === 0) {
    return { incomplete: `no tsconfig.json in ${projectDir}; nothing was type-checked` };
  }
  const solution = configs.filter(isSolutionStyleConfig);
  if (solution.length > 0) {
    return {
      incomplete: `${solution.map((c) => path.basename(c)).join(", ")} lists no files (solution-style); nothing was type-checked`,
    };
  }

  const runs = await Promise.all(
    configs.map((config) => {
      const buildInfo = tsBuildInfoPath(projectDir, config);
      fs.mkdirSync(path.dirname(buildInfo), { recursive: true });
      return runToolAsync(
        tscRunner,
        ["-p", config, "--noEmit", "--incremental", "--tsBuildInfoFile", buildInfo, "--pretty", "false"],
        projectDir,
      );
    }),
  );
  const failures = [];
  for (const [i, typecheck] of runs.entries()) {
    const output = `${typecheck.stdout || ""}\n${typecheck.stderr || ""}`.trim();
    if (typecheck.error || typecheck.status === null || /MODULE_NOT_FOUND/.test(output)) {
      return { incomplete: `tsc failed to run for ${path.basename(configs[i])}: ${output.slice(0, 300)}` };
    }
    if (typecheck.status !== 0) failures.push(`${path.basename(configs[i])}:\n${output}`);
  }
  if (failures.length > 0) {
    recordCheck(conversationId, { check: "tsc", result: "fail" });
    return {
      followup_message: `TypeScript check failed. These type errors are non-fixable automatically.\n\n${failures.join("\n\n").slice(0, 4000)}`,
      notes,
    };
  }
  recordCheck(conversationId, { check: "tsc", result: "pass" });
  return { notes };
}

const RELATED_MAX_PARALLEL = 4;
const RELATED_MAX_PER_FILE = 10;
const RELATED_BUDGET_MS = 25000;

/** Runs `worker` over `items`, at most `limit` at once; results keep order. */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(lanes);
  return results;
}

/** pass | fail | no-tests | incomplete for one `vitest related --run` result. */
function classifyRelated(run) {
  const output = `${run.stdout || ""}\n${run.stderr || ""}`.trim();
  if (run.error || run.status === null) return { kind: "incomplete", output };
  // `vitest related` exits 0 when nothing is related, so the text decides.
  if (/No test files found/i.test(output)) return { kind: "no-tests", output };
  if (run.status === 0) return { kind: "pass", output };
  if (isVitestStartupFailure(run.status, output)) return { kind: "incomplete", output };
  return { kind: "fail", output };
}

async function checkVitest(files, { appRoot: projectDir, kitRoot }, conversationId, stopAt = Infinity) {
  const candidates = [
    ...new Set(
      files
        .map((f) => path.relative(projectDir, path.resolve(projectDir, f)))
        .filter((rel) => !rel.startsWith("..") && requiresTest(rel)),
    ),
  ];
  if (candidates.length === 0) return {};
  if (!isToolEnabled("vitest")) return { skipped: "vitest disabled in hooks-config.json" };
  // A valid file-level compliance:no-test waiver exempts a file from this step.
  const targets = candidates.filter((rel) => {
    try {
      const waiver = findFileWaiver(fs.readFileSync(path.join(projectDir, rel), "utf8"));
      return !(waiver && waiver.status === "valid");
    } catch {
      return true;
    }
  });
  if (targets.length === 0) return {};
  if (!nodeSupportsVitest(process.versions.node)) {
    return {
      incomplete: `hook runs on Node ${process.versions.node}; Vitest 4 needs Node >= ${VITEST_MIN_NODE.join(".")}`,
    };
  }
  const vitestRunner = findVitestRunner(projectDir, kitRoot);
  if (!vitestRunner) return { incomplete: "vitest is not installed in the app or the kit folder" };
  const notes = [runnerNote("vitest", vitestRunner, kitRoot)].filter(Boolean);

  const deadline = Math.min(Date.now() + RELATED_BUDGET_MS, stopAt);
  const relatedRun = async (group) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { files: group, kind: "incomplete", output: "time budget exhausted" };
    const run = await runToolAsync(vitestRunner, ["related", "--run", ...vitestProjectArgs(kitRoot), ...group], projectDir, remaining);
    return { files: group, ...classifyRelated(run) };
  };
  // Per-file runs say exactly which file has no tests; past the cap, one batch run.
  const groups =
    targets.length > RELATED_MAX_PER_FILE ? [targets] : targets.map((rel) => [rel]);
  const outcomes = await mapLimit(groups, RELATED_MAX_PARALLEL, relatedRun);

  const failing = outcomes.filter((o) => o.kind === "fail");
  const uncovered = outcomes.filter((o) => o.kind === "no-tests").flatMap((o) => o.files);
  const incomplete = outcomes.filter((o) => o.kind === "incomplete");
  if (failing.length > 0 || uncovered.length > 0) {
    recordCheck(conversationId, { check: "vitest", result: "fail" });
    const parts = [];
    if (failing.length > 0) {
      parts.push(
        `Tests related to the files you changed are failing. Fix before continuing.\n\n${failing.map((o) => o.output).join("\n\n").slice(0, 4000)}`,
      );
    }
    if (uncovered.length > 0) {
      parts.push(
        `no tests cover: ${uncovered.join(", ")}. Add a sibling *.spec.ts or *.test.ts.`,
      );
    }
    return { followup_message: parts.join("\n\n"), notes };
  }
  if (incomplete.length > 0) {
    return {
      incomplete: `vitest failed to start or finish for ${incomplete.flatMap((o) => o.files).join(", ")}: ${incomplete[0].output.slice(0, 300)}`,
    };
  }
  recordCheck(conversationId, { check: "vitest-related", result: "pass" });
  return { notes };
}

if (require.main === module) {
  main();
}

module.exports = {
  main,
  nodeSupportsVitest,
  pickTsConfigs,
  isSolutionStyleConfig,
  tsBuildInfoPath,
};
