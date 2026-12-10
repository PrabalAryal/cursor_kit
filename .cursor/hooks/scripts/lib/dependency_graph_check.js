/**
 * Architecture compliance: "Enforce module boundaries and dependency
 * rules", "Prevent circular dependencies" — runs dependency-cruiser
 * against `.compliance/.dependency-cruiser.cjs` whenever a TS/JS file changes this
 * turn, same two-phase (collect on edit, run on stop) pattern as
 * `quality_check.js` so it doesn't shell out on every keystroke.
 *
 * Nothing to check when no changed file is under `src/` — this kit ships
 * before the real application code exists. A missing dependency-cruiser
 * or config is reported as incomplete, never as a pass.
 * The runner is the app's own install, else the kit folder's
 * (`findKitNodeModules`), and a kit install is named in the reply note.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { isHookEnabled, isToolEnabled } = require("./hook_toggle");
const { parseOnly, rejectOnly } = require("./only_arg");
const { findKitFile, findKitNodeModules } = require("./tool_bins");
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
 * The app's own install first; else the kit folder's (multi-repo or a
 * kit-local npm install). `source` says which one was used: "app" or "kit".
 */
function findDepcruiseRunner(appRoot, kitRoot) {
  const jsPath = ["dependency-cruiser", "bin", "dependency-cruise.mjs"];
  const binNames = ["depcruise", "depcruise.cmd"];
  const local = runnerIn(path.join(appRoot, "node_modules"), jsPath, binNames);
  if (local) return { ...local, source: "app" };
  const kitModules = kitRoot && findKitNodeModules(kitRoot);
  const kit = kitModules && runnerIn(kitModules, jsPath, binNames);
  return kit ? { ...kit, source: "kit", where: kitModules } : null;
}

/** "dependency-cruiser: kit install (<path>)" when the kit's install was used, else null. */
function runnerNote(runner, kitRoot) {
  return runner.source === "kit"
    ? `dependency-cruiser: kit install (${path.relative(kitRoot, runner.where) || runner.where})`
    : null;
}

function isMissingToolOutput(output) {
  const text = String(output || "");
  return /MODULE_NOT_FOUND/i.test(text) || /Cannot find module/i.test(text) || /ENOENT/i.test(text);
}

async function main() {
  // This script takes no --only value; any --only is a configuration error.
  const parsed = parseOnly(process.argv, []);
  if (parsed.error) {
    rejectOnly(parsed.error);
    return;
  }
  if (!isHookEnabled("dependency_graph_check")) {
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
    `cursor-depcruise-${input.conversation_id || "default"}.txt`,
  );

  if (input.hook_event_name === "afterFileEdit") {
    const filePath = input.file_path || "";
    if (/\.(?:[cm]?js|jsx|ts|tsx)$/i.test(filePath) && !isHookInfrastructurePath(filePath)) {
      fs.appendFileSync(listPath, `${filePath}\n`);
    }
    reply({});
    return;
  }

  if (input.hook_event_name !== "stop" || input.status !== "completed" || !fs.existsSync(listPath)) {
    reply({});
    return;
  }

  const projectDir = process.env.CURSOR_PROJECT_DIR || process.cwd();
  if (!isToolEnabled("dependency_cruiser")) {
    reply({ skipped: "dependency-cruiser disabled in hooks-config.json" });
    return;
  }
  const all = [
    ...new Set(fs.readFileSync(listPath, "utf8").split(/\r?\n/).filter(Boolean)),
  ];
  const plan = planApps(all, projectDir);
  const unattributed = unattributedNote(plan);
  const deadline = stopDeadline();
  const followups = [];
  const incomplete = [];
  const notChecked = [];
  const toolNotes = [];
  for (const group of plan.groups) {
    const label = appLabel(plan, group.appRoot);
    if (deadline - Date.now() <= 0) {
      notChecked.push(label);
      continue;
    }
    const outcome = checkApp(group.files, group.appRoot, plan.kitRoot);
    const tag = plan.layout === "multirepo" ? `[${label}] ` : "";
    for (const n of outcome.notes || []) toolNotes.push(`${tag}${n}`);
    if (outcome.followup_message) followups.push(`${tag}${outcome.followup_message}`);
    if (outcome.incomplete) incomplete.push(`${tag}${outcome.incomplete}`);
  }
  if (notChecked.length > 0) {
    incomplete.push(`stop budget exhausted; apps not checked: ${notChecked.join(", ")}`);
  }
  const note = [unattributed, ...toolNotes].filter(Boolean).join("; ");
  const extra = note ? { note } : {};
  if (followups.length > 0) {
    reply({
      followup_message: [...followups, ...incomplete.map((m) => `INCOMPLETE ${m}`)].join("\n\n"),
      ...extra,
    });
    return;
  }
  if (incomplete.length > 0) {
    reply({ incomplete: incomplete.join("; "), ...extra });
    return;
  }
  reply(extra);
}

/** One dependency-cruiser run for one app. Configs from kitRoot, everything else appRoot. */
function checkApp(files, appRoot, kitRoot) {
  const srcDir = path.join(appRoot, "src");
  // Changed files under src/ only; depcruise follows their imports, so cycles
  // through them are still found.
  const targets = files
    .map((f) => path.resolve(appRoot, f))
    .filter((f) => f.startsWith(`${srcDir}${path.sep}`) && fs.existsSync(f))
    .map((f) => path.relative(appRoot, f));
  if (targets.length === 0) return {};

  const runner = findDepcruiseRunner(appRoot, kitRoot);
  if (!runner) {
    return { incomplete: "dependency-cruiser is not installed in the app or the kit folder" };
  }
  const notes = [runnerNote(runner, kitRoot)].filter(Boolean);
  const configPath = findKitFile(kitRoot, ".dependency-cruiser.cjs");
  if (!configPath) {
    return { incomplete: "no .dependency-cruiser.cjs in .compliance/ or the project root", notes };
  }

  const [cmd, ...baseArgs] = runner.argv;
  const result = spawnSync(cmd, [...baseArgs, ...targets, "--config", configPath], {
    cwd: appRoot,
    encoding: "utf8",
    windowsHide: true,
    shell: runner.shell,
  });

  const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  if (result.error || result.status === null || isMissingToolOutput(output)) {
    return { incomplete: `dependency-cruiser failed to run: ${output.slice(0, 300)}`, notes };
  }
  if (result.status !== 0 && output) {
    return {
      followup_message: `dependency-cruiser found an architecture violation (circular dependency or forbidden module boundary). Fix before continuing.\n\n${output.slice(0, 4000)}`,
      notes,
    };
  }
  return { notes };
}

main();
