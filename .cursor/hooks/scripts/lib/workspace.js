const fs = require("fs");
const path = require("path");
const { CURSOR_DIR } = require("./paths");

function exists(p) {
  return fs.existsSync(p);
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** Realpath of `p`; a not-yet-created path resolves via its nearest existing ancestor. */
function realpathLoose(p) {
  const abs = path.resolve(p);
  const tail = [];
  let cur = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function pickTarget({ filePath, cwd, workspaceRoots }) {
  if (filePath) return filePath;
  if (cwd) return cwd;
  return Array.isArray(workspaceRoots) && workspaceRoots[0]
    ? workspaceRoots[0]
    : null;
}

function kitFolder(kitRoot) {
  for (const name of [".compliance", "compliance"]) {
    const dir = path.join(kitRoot, name);
    if (exists(dir)) return dir;
  }
  return null;
}

function detectProfile(appRoot) {
  const pkg = readJson(path.join(appRoot, "package.json")) || {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if (deps["@angular/core"]) return "angular";
  if (deps.express || exists(path.join(appRoot, "src", "controllers"))) {
    return "express";
  }
  return "generic";
}

function readProfileName(file) {
  const data = readJson(file);
  return data && typeof data.profile === "string" ? data.profile : null;
}

function resolveProfile(mode, appRoot, kitRoot, kitDir) {
  if (mode === "monorepo") {
    const candidates = [
      kitDir && path.join(kitDir, "compliance.profile.json"),
      path.join(kitRoot, "compliance.profile.json"),
    ].filter(Boolean);
    for (const file of candidates) {
      const name = readProfileName(file);
      if (name) return name;
    }
    return detectProfile(appRoot);
  }
  if (kitDir) {
    const name = readProfileName(
      path.join(kitDir, "profiles", `${path.basename(appRoot)}.json`),
    );
    if (name) return name;
  }
  return detectProfile(appRoot);
}

/** Longest app path from <kit folder>/workspace.json that contains target. */
function listedApp(kitRoot, kitDir, target) {
  const config = kitDir && readJson(path.join(kitDir, "workspace.json"));
  if (!config || !Array.isArray(config.apps)) return null;
  let best = null;
  for (const app of config.apps) {
    if (!app || typeof app.path !== "string") continue;
    const dir = realpathLoose(path.resolve(kitRoot, app.path));
    if (!dir || !isInside(dir, kitRoot) || dir === kitRoot) continue;
    if (isInside(target, dir) && (!best || dir.length > best.length)) best = dir;
  }
  return best;
}

function walkUp(target, kitRoot, kitDir) {
  let cur = target;
  // A file (or a not-yet-created path) starts from its directory.
  try {
    if (!fs.statSync(cur).isDirectory()) cur = path.dirname(cur);
  } catch {
    cur = path.dirname(cur);
  }
  const kitDirs = [kitDir, path.join(kitRoot, ".cursor"), path.join(kitRoot, "cursor")]
    .filter(Boolean)
    .map((d) => realpathLoose(d));
  while (cur !== kitRoot && isInside(cur, kitRoot)) {
    if (kitDirs.some((d) => d && isInside(cur, d))) return null;
    if (exists(path.join(cur, "package.json"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/** Nearest directory below kitRoot (walking up from target) that has its own .git. */
function nestedRepo(target, kitRoot) {
  let cur = target;
  try {
    if (!fs.statSync(cur).isDirectory()) cur = path.dirname(cur);
  } catch {
    cur = path.dirname(cur);
  }
  while (cur !== kitRoot && isInside(cur, kitRoot)) {
    if (exists(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function resolve({ filePath, cwd, workspaceRoots, kitRoot } = {}) {
  const rawTarget = pickTarget({ filePath, cwd, workspaceRoots });
  if (!rawTarget) {
    return { error: "unresolvable", reason: "no filePath, cwd or workspace root" };
  }
  const target = realpathLoose(rawTarget);
  const root = realpathLoose(kitRoot || path.dirname(CURSOR_DIR));
  if (!target || !root) {
    return { error: "unresolvable", reason: `cannot resolve ${rawTarget}` };
  }
  if (!isInside(target, root)) {
    return { error: "outside-kit", reason: `${target} is outside ${root}` };
  }

  const kitDir = kitFolder(root);
  const finish = (mode, appRoot) => {
    const src = appRoot && path.join(appRoot, "src");
    return {
      mode,
      kitRoot: root,
      appRoot,
      srcRoot: src && exists(src) ? src : null,
      profile: appRoot ? resolveProfile(mode, appRoot, root, kitDir) : null,
    };
  };

  const nested = nestedRepo(target, root);
  if (nested) return finish("multirepo", nested);

  if (exists(path.join(root, "package.json"))) return finish("monorepo", root);

  const appRoot = listedApp(root, kitDir, target) || walkUp(target, root, kitDir);
  return appRoot ? finish("multirepo", appRoot) : finish("workspace", null);
}

/** True when `dir` looks like a multi-repo parent: workspace.json or app folders. */
function hasMultirepoEvidence(dir) {
  if (exists(path.join(kitFolder(dir) || dir, "workspace.json"))) return true;
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).some(
      (e) =>
        e.isDirectory() &&
        !e.name.startsWith(".") &&
        e.name !== "node_modules" &&
        exists(path.join(dir, e.name, "package.json")),
    );
  } catch {
    return false;
  }
}

/**
 * Turn-end plan: which files belong to which app.
 * `single` layout (a package.json at projectDir, or no sign of apps below it)
 * is the pre-multirepo behaviour: one group, appRoot === kitRoot === projectDir.
 * Otherwise files are grouped by resolve({filePath}).appRoot; "workspace" files
 * are skipped; files outside the kit or unresolvable are `unattributed`.
 */
function planApps(files, projectDir) {
  const dir = path.resolve(projectDir);
  const single = () => ({
    layout: "single",
    kitRoot: dir,
    groups: [{ appRoot: dir, files: [...files] }],
    unattributed: [],
  });
  const rootHasPkg = exists(path.join(dir, "package.json"));

  const resolved = files.map((file) => ({
    file,
    r: resolve({ filePath: path.resolve(dir, file), kitRoot: dir }),
  }));
  const anyMulti = resolved.some((x) => x.r.mode === "multirepo");
  if (rootHasPkg ? !anyMulti : !anyMulti && !hasMultirepoEvidence(dir)) {
    return single();
  }

  const byApp = new Map();
  const unattributed = [];
  let kitRoot = dir;
  for (const { file, r } of resolved) {
    if (r.kitRoot) kitRoot = r.kitRoot;
    if (r.error) unattributed.push(file);
    else if (r.mode === "multirepo" || r.mode === "monorepo") {
      if (!byApp.has(r.appRoot)) byApp.set(r.appRoot, []);
      byApp.get(r.appRoot).push(file);
    }
  }
  return {
    layout: "multirepo",
    kitRoot,
    groups: [...byApp].map(([appRoot, list]) => ({ appRoot, files: list })),
    unattributed,
  };
}

/** Wall-clock end of the stop budget (set by compliance-check.js), or Infinity. */
function stopDeadline(env = process.env) {
  const n = Number(env.COMPLIANCE_STOP_DEADLINE_MS);
  return Number.isFinite(n) && n > 0 ? n : Infinity;
}

/** "not attributed to any app: a, b" (never "incomplete"), or null. */
function unattributedNote(plan) {
  return plan.unattributed.length > 0
    ? `not attributed to any app: ${plan.unattributed.join(", ")}`
    : null;
}

/** Short app label for multi-repo messages. */
function appLabel(plan, appRoot) {
  return path.relative(plan.kitRoot, appRoot) || ".";
}

module.exports = {
  resolve,
  kitFolder,
  planApps,
  stopDeadline,
  unattributedNote,
  appLabel,
};
