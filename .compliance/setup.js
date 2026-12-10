#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports, no-console, @typescript-eslint/explicit-function-return-type, security/detect-non-literal-fs-filename -- standalone CommonJS CLI; paths are under the working directory */
/**
 * Compliance Kit setup. Run from the project root: `node .compliance/setup.js`.
 *
 * The project root is process.cwd(); `__dirname` is only the kit folder
 * (`.compliance/`). Every step is idempotent and never overwrites a file the
 * project owns: it adds what is missing, rewrites a kit script only when its
 * value is exactly an old kit default, and lists (never deletes) stale files.
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const KIT_DIR_NAMES = new Set([".compliance", "compliance"]);
const KIT_DIR_NAME = KIT_DIR_NAMES.has(path.basename(__dirname))
  ? path.basename(__dirname)
  : ".compliance";
const root = process.cwd();
const kitDir = __dirname;
const packagePath = path.join(root, "package.json");
const noInstall = process.argv.includes("--no-install");
// --adopt: the older install model (kit scripts and devDependencies are written
// into the project's own package.json). Default mode never touches it.
const adopt = process.argv.includes("--adopt");

const HOOKS_PATH = `${KIT_DIR_NAME}/githooks`;
const LEGACY_HOOKS_PATH = ".githooks";
const GITIGNORE_BEGIN =
  "# >>> compliance-kit (managed block; edited by .compliance/setup.js) >>>";
const GITIGNORE_END = "# <<< compliance-kit <<<";
const GITIGNORE_LINES = [
  `${KIT_DIR_NAME}/tools/bin/*`,
  `!${KIT_DIR_NAME}/tools/bin/.gitkeep`,
];

// Vitest and its coverage provider must share one version (coverage-v8 needs it).
const PINNED_VITEST = "4.1.12";

const eslintConfig = `${KIT_DIR_NAME}/eslint.config.js`;
const eslintLint = `eslint -c ${eslintConfig} --no-error-on-unmatched-pattern "{src,tests}/**/*.{ts,js}" ".compliance/*.config.js" ".compliance/tests/**/*.js" ".cursor/eslint/**/*.js"`;
const vitestBase = `--config ${KIT_DIR_NAME}/vitest.config.js`;
// Prettier reads ignore patterns relative to the ignore file's folder, so the
// project-root exclusions are negated here (see .compliance/.prettierignore).
const prettierRootIgnores =
  '"!.cursor" "!.github" "!package-lock.json" "!**/*.md" "!**/*.mdc" "!**/*.yml" "!**/*.toml"';
const prettier = (mode) =>
  `prettier --config ${KIT_DIR_NAME}/.prettierrc.json --ignore-path .gitignore --ignore-path ${KIT_DIR_NAME}/.prettierignore ${mode} . ${prettierRootIgnores}`;
const gitleaks = `node ${KIT_DIR_NAME}/tools/run.js gitleaks detect --no-git --no-banner --redact --exit-code 1 --source . --config ${KIT_DIR_NAME}/.gitleaks.toml`;
const semgrep = `node ${KIT_DIR_NAME}/tools/run.js semgrep --error --config ${KIT_DIR_NAME}/.semgrep.yml .`;
const depcruise = `depcruise src --config ${KIT_DIR_NAME}/.dependency-cruiser.cjs`;

// Kit commands. Each is added only when the name is absent; none is overwritten
// unless its value is exactly an old kit default (see legacyKitScripts).
const complianceScripts = {
  "compliance:typecheck": `node ${KIT_DIR_NAME}/tools/compliance_typecheck.js`,
  "compliance:build": `node ${KIT_DIR_NAME}/tools/compliance_build.js`,
  "compliance:lint": eslintLint,
  "compliance:format": prettier("--write"),
  "compliance:format:check": prettier("--check"),
  "compliance:test": `vitest run ${vitestBase} --project project`,
  "compliance:test:coverage": `vitest run ${vitestBase} --project project --coverage`,
  "compliance:selftest": `node ${KIT_DIR_NAME}/tools/selftest.js`,
  "compliance:depcruise": depcruise,
  "compliance:audit": "npm audit --audit-level=high",
  "compliance:audit:prod": "npm audit --omit=dev --audit-level=high",
  "compliance:secrets": gitleaks,
  "compliance:semgrep": semgrep,
  "compliance:tools:setup": `node ${KIT_DIR_NAME}/tools/install.js`,
  "compliance:tools:verify": `node ${KIT_DIR_NAME}/tools/verify.js`,
  "compliance:report":
    "node .cursor/hooks/scripts/compliance-check.js --report",
  "compliance:setup": `node ${KIT_DIR_NAME}/setup.js`,
};

// Plain names stay as aliases for existing users and hooks.
const plainScripts = {
  typecheck: complianceScripts["compliance:typecheck"],
  test: complianceScripts["compliance:test"],
  "test:watch": `vitest ${vitestBase} --project project`,
  "test:coverage": complianceScripts["compliance:test:coverage"],
  lint: eslintLint,
  format: complianceScripts["compliance:format"],
  "format:check": complianceScripts["compliance:format:check"],
  depcruise,
  audit: "npm audit --audit-level=high",
  "audit:prod": "npm audit --omit=dev --audit-level=high",
  secrets: gitleaks,
  semgrep,
  "tools:setup": complianceScripts["compliance:tools:setup"],
  "tools:verify": complianceScripts["compliance:tools:verify"],
  "hooks:sync": "node .cursor/hooks/scripts/lib/sync_hooks.js",
  "setup:hooks": `node ${KIT_DIR_NAME}/setup.js --setup-hooks`,
};

// Values the previous kit layout wrote. A script is rewritten only when it
// equals one of these exactly, so a script the project edited is never touched.
const oldEslintLint =
  'eslint "{src,tests}/**/*.{ts,js}" "*.config.js" ".cursor/eslint/**/*.js"';
const oldGitleaks =
  "node tools/run.js gitleaks detect --no-git --no-banner --redact --exit-code 1 --source . --config .gitleaks.toml";
const oldSemgrep = "node tools/run.js semgrep --error --config .semgrep.yml .";
const oldDepcruise = "depcruise src --config .dependency-cruiser.cjs";
const legacyKitScripts = {
  "compliance:typecheck": "node tools/compliance_typecheck.js",
  "compliance:build": "node tools/compliance_build.js",
  "compliance:lint": oldEslintLint,
  "compliance:format": "prettier --write .",
  "compliance:format:check": "prettier --check .",
  "compliance:test": "vitest run",
  "compliance:test:coverage": "vitest run --coverage",
  "compliance:depcruise": oldDepcruise,
  "compliance:secrets": oldGitleaks,
  "compliance:semgrep": oldSemgrep,
  "compliance:tools:setup": "node tools/install.js",
  "compliance:tools:verify": "node tools/verify.js",
  "compliance:setup": "node compliance_setup.js",
};
// Plain aliases are migrated only when the old value names a kit path. Generic
// ones (`test`, `format`, ...) may be the project's own and are left alone.
const legacyPlainScripts = {
  typecheck: "node tools/compliance_typecheck.js",
  lint: oldEslintLint,
  depcruise: oldDepcruise,
  secrets: oldGitleaks,
  semgrep: oldSemgrep,
  "tools:setup": "node tools/install.js",
  "tools:verify": "node tools/verify.js",
  "setup:hooks": "node compliance_setup.js --setup-hooks",
};

// Only for projects that already depend on @angular/core.
const angularScripts = {
  ng: "ng",
  start: "ng serve",
  build: "ng build",
  "build:dev": "ng build --configuration development",
};

const angularDevDependencies = {
  "@angular/build": "^22.2.0",
  "@angular/cli": "^22.2.0",
  "@angular/compiler-cli": "^22.2.0",
  "@angular-eslint/eslint-plugin": "^22.2.0",
  "@angular-eslint/eslint-plugin-template": "^22.2.0",
  "@angular-eslint/template-parser": "^22.2.0",
  typescript: "~6.0.2",
};

const devDependencies = {
  "@eslint/js": "^9.39.5",
  "@types/node": "^22.10.0",
  "@typescript-eslint/utils": "^8.72.1",
  "dependency-cruiser": "^16.10.4",
  eslint: "^9.39.5",
  "eslint-plugin-boundaries": "7.4.1",
  "eslint-plugin-check-file": "3.3.2",
  "eslint-plugin-import": "^2.32.0",
  "eslint-plugin-jsx-a11y": "^6.10.2",
  "eslint-plugin-node": "^11.1.0",
  "eslint-plugin-promise": "^7.3.0",
  "eslint-plugin-react": "^7.37.5",
  "eslint-plugin-react-hooks": "^5.2.0",
  "eslint-plugin-security": "^4.0.1",
  "eslint-plugin-vitest": "^0.5.4",
  globals: "^17.12.0",
  prettier: "^3.6.2",
  "typescript-eslint": "^8.70.1",
};

// Every kit-owned file outside .compliance/ (the allowlist for MANIFEST.json).
// A project's own files in these folders are never listed here.
const KIT_FILES_OUTSIDE = [
  ".cursor/agents/debugger.md",
  ".cursor/agents/performance-auditor.md",
  ".cursor/agents/reviewer.md",
  ".cursor/agents/security-auditor.md",
  ".cursor/agents/test-verifier.md",
  ".cursor/compliance-checklist.json",
  ".cursor/eslint/README.md",
  ".cursor/eslint/profiles.js",
  ".cursor/eslint/project-rules.js",
  ".cursor/hooks.json",
  ".cursor/hooks/README.md",
  ".cursor/hooks/hooks-config.json",
  ".cursor/hooks/hooks.json",
  ".cursor/hooks/scripts/approval-check.js",
  ".cursor/hooks/scripts/compliance-check.js",
  ".cursor/hooks/scripts/coverage-ratchet.js",
  ".cursor/hooks/scripts/framework-guard.js",
  ".cursor/hooks/scripts/lib/check_log.js",
  ".cursor/hooks/scripts/lib/compliance_gate.js",
  ".cursor/hooks/scripts/lib/compliance_report.js",
  ".cursor/hooks/scripts/lib/confirm_shell.js",
  ".cursor/hooks/scripts/lib/deny_sensitive_reads.js",
  ".cursor/hooks/scripts/lib/deny_sensitive_shell_reads.js",
  ".cursor/hooks/scripts/lib/dependency_graph_check.js",
  ".cursor/hooks/scripts/lib/dev_time_nudge_detect.js",
  ".cursor/hooks/scripts/lib/dev_time_nudge_emit.js",
  ".cursor/hooks/scripts/lib/dod_report_capture.js",
  ".cursor/hooks/scripts/lib/dod_report_enforcer.js",
  ".cursor/hooks/scripts/lib/error_policy.js",
  ".cursor/hooks/scripts/lib/format_after_edit.js",
  ".cursor/hooks/scripts/lib/framework_paths.js",
  ".cursor/hooks/scripts/lib/hook_toggle.js",
  ".cursor/hooks/scripts/lib/only_arg.js",
  ".cursor/hooks/scripts/lib/paths.js",
  ".cursor/hooks/scripts/lib/patterns.js",
  ".cursor/hooks/scripts/lib/protect_framework.js",
  ".cursor/hooks/scripts/lib/quality_check.js",
  ".cursor/hooks/scripts/lib/security_scan.js",
  ".cursor/hooks/scripts/lib/session_cleanup.js",
  ".cursor/hooks/scripts/lib/sync_hooks.js",
  ".cursor/hooks/scripts/lib/test_scope.js",
  ".cursor/hooks/scripts/lib/tool_bins.js",
  ".cursor/hooks/scripts/lib/waivers.js",
  ".cursor/hooks/scripts/lib/workspace.js",
  ".cursor/hooks/scripts/prompt-capture.js",
  ".cursor/hooks/scripts/waiver-report.js",
  ".cursor/permissions.json",
  ".cursor/rules/README.md",
  ".cursor/rules/custom/045-realtime-pipeline-discipline.mdc",
  ".cursor/rules/custom/100-lang-typescript.mdc",
  ".cursor/rules/custom/110-lang-python.mdc",
  ".cursor/rules/custom/learned-preferences.mdc",
  ".cursor/rules/global/standity-rules.mdc",
  ".cursor/skills/README.md",
  ".cursor/skills/custom/framework-specific-skill/SKILL.md",
  ".cursor/skills/custom/project-specific-skill/SKILL.md",
  ".cursor/skills/global/code-review/SKILL.md",
  ".cursor/skills/global/compliance-validation/SKILL.md",
  ".cursor/skills/global/security-check/SKILL.md",
  ".cursorignore",
  ".github/CODEOWNERS",
  ".github/workflows/compliance.yml",
];

/** True when a direct, non-hidden subfolder of `dir` has its own package.json. */
function hasAppsBelow(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .some(
        (entry) =>
          entry.isDirectory() &&
          !entry.name.startsWith(".") &&
          entry.name !== "node_modules" &&
          fs.existsSync(path.join(dir, entry.name, "package.json")),
      );
  } catch {
    return false;
  }
}

/**
 * Multi-repo mode: `--multi-repo`, or no root package.json with apps below it.
 * Never selected when the root already has a package.json (monorepo mode).
 */
function isMultiRepo() {
  if (process.argv.includes("--multi-repo")) return true;
  return !fs.existsSync(packagePath) && hasAppsBelow(root);
}

/**
 * Kit-level install (multi-repo and default mode): the kit's devDependencies go
 * into <kit>/package.json and <kit>/node_modules. The root package.json and
 * every app's are never touched (a root package.json would flip a multi-repo
 * workspace into monorepo mode).
 */
function installKitDependencies() {
  const kitPackagePath = path.join(kitDir, "package.json");
  const existed = fs.existsSync(kitPackagePath);
  const pkg = existed
    ? JSON.parse(fs.readFileSync(kitPackagePath, "utf8"))
    : { name: "compliance-kit-deps", version: "1.0.0", private: true };
  pkg.devDependencies = pkg.devDependencies || {};
  const declared = (name) => name in pkg.devDependencies;
  addIfAbsent(pkg.devDependencies, devDependencies, declared);
  // eslint.config.js requires the @angular-eslint plugins unconditionally, and
  // typescript-eslint and the tsc fallback need typescript.
  const configPlugins = Object.fromEntries(
    Object.entries(angularDevDependencies).filter(([name]) =>
      name.startsWith("@angular-eslint/"),
    ),
  );
  addIfAbsent(
    pkg.devDependencies,
    {
      ...configPlugins,
      typescript: angularDevDependencies.typescript,
      vitest: PINNED_VITEST,
      "@vitest/coverage-v8": PINNED_VITEST,
    },
    declared,
  );
  fs.writeFileSync(kitPackagePath, `${JSON.stringify(pkg, null, 2)}\n`);
  fs.writeFileSync(path.join(kitDir, ".gitignore"), "node_modules/\n");
  console.log(
    `${existed ? "Updated" : "Created"} ${KIT_DIR_NAME}/package.json (kit devDependencies); root and app package.json files untouched.`,
  );
}

/**
 * True when the project's package.json already holds kit-managed scripts from
 * an earlier (adopted) setup. Read-only: those keys are never changed here.
 */
function hasAdoptedLayout() {
  try {
    const scripts = JSON.parse(fs.readFileSync(packagePath, "utf8")).scripts;
    return Object.keys(complianceScripts).some(
      (name) => name in (scripts || {}),
    );
  } catch {
    return false;
  }
}

function folderPackageName() {
  const name = path
    .basename(root)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
  return name || "project";
}

/** The exact vitest version to pair coverage-v8 with, or null if it cannot be matched. */
function matchVitestVersion(spec) {
  if (/^\d+\.\d+\.\d+$/.test(spec)) return spec;
  try {
    const installed = JSON.parse(
      fs.readFileSync(
        path.join(root, "node_modules", "vitest", "package.json"),
        "utf8",
      ),
    ).version;
    if (/^\d+\.\d+\.\d+$/.test(installed)) return installed;
  } catch {
    // not installed
  }
  return null;
}

/** Adds missing keys at the end of `section`; returns the names added. */
function addIfAbsent(section, entries, isPresent = (name) => name in section) {
  const added = [];
  for (const [name, value] of Object.entries(entries)) {
    if (isPresent(name)) continue;
    section[name] = value;
    added.push(name);
  }
  return added;
}

/**
 * Rewrites a script whose value is exactly an old kit default; returns the
 * names rewritten. Any other existing value is the project's own and is kept.
 */
function migrateScripts(section, oldValues, newValues) {
  const migrated = [];
  for (const [name, oldValue] of Object.entries(oldValues)) {
    if (section[name] !== oldValue || section[name] === newValues[name])
      continue;
    section[name] = newValues[name];
    migrated.push(name);
  }
  return migrated;
}

/** Declared dependency names from the project's package.json (empty if unreadable). */
function declaredPackages() {
  try {
    const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
    return new Set([
      ...Object.keys(pkg.dependencies || {}),
      ...Object.keys(pkg.devDependencies || {}),
    ]);
  } catch {
    return new Set();
  }
}

/**
 * Copies a legacy root file into `.compliance/` when the kit folder has none.
 * The root file is left in place. Returns true when a copy was made.
 */
function migrateRootFile(name) {
  const target = path.join(kitDir, name);
  const legacy = path.join(root, name);
  if (fs.existsSync(target) || !fs.existsSync(legacy)) return false;
  fs.copyFileSync(legacy, target);
  console.log(
    `Copied legacy root ${name} to ${KIT_DIR_NAME}/${name} (root file kept).`,
  );
  return true;
}

/**
 * Writes .compliance/compliance.profile.json only when it is absent. Never
 * overwrites, so a second run changes nothing. A legacy root profile is copied
 * first. Detection: @angular/core -> angular; express declared or
 * src/controllers present -> express; else generic.
 */
function ensureProfile() {
  const profilePath = path.join(kitDir, "compliance.profile.json");
  migrateRootFile("compliance.profile.json");
  if (fs.existsSync(profilePath)) {
    console.log(`${KIT_DIR_NAME}/compliance.profile.json exists; kept as is.`);
    return;
  }
  const declared = declaredPackages();
  let profile = "generic";
  let why = "no @angular/core, no express and no src/controllers found";
  if (declared.has("@angular/core")) {
    profile = "angular";
    why = "@angular/core is declared";
  } else if (declared.has("express")) {
    profile = "express";
    why = "express is declared";
  } else if (fs.existsSync(path.join(root, "src", "controllers"))) {
    profile = "express";
    why = "src/controllers exists";
  }
  fs.writeFileSync(profilePath, `${JSON.stringify({ profile }, null, 2)}\n`);
  console.log(
    `Created ${KIT_DIR_NAME}/compliance.profile.json: profile "${profile}" (${why}).`,
  );
}

function updatePackageJson() {
  const existed = fs.existsSync(packagePath);
  const original = existed ? fs.readFileSync(packagePath, "utf8") : "";
  const pkg = existed
    ? JSON.parse(original)
    : { name: folderPackageName(), version: "1.0.0", private: true };
  const before = JSON.stringify(pkg);
  pkg.scripts = pkg.scripts || {};
  pkg.devDependencies = pkg.devDependencies || {};
  const declared = (name) =>
    name in (pkg.dependencies || {}) || name in pkg.devDependencies;
  const isAngular = declared("@angular/core");

  const migrated = [
    ...migrateScripts(pkg.scripts, legacyKitScripts, complianceScripts),
    ...migrateScripts(pkg.scripts, legacyPlainScripts, plainScripts),
  ];
  if (migrated.length > 0) {
    console.log(
      `Migrated scripts to the ${KIT_DIR_NAME}/ layout: ${migrated.join(", ")}.`,
    );
  }
  addIfAbsent(pkg.scripts, complianceScripts);
  addIfAbsent(pkg.scripts, plainScripts);
  if (isAngular) addIfAbsent(pkg.scripts, angularScripts);
  addIfAbsent(pkg.devDependencies, devDependencies, declared);

  if (isAngular) {
    addIfAbsent(pkg.devDependencies, angularDevDependencies, declared);
  } else {
    console.log(
      "Notice: @angular/core is not declared; skipped the Angular scripts and packages (@angular/*, @angular-eslint/*, typescript).",
    );
  }

  const vitestSpec =
    (pkg.devDependencies || {}).vitest || (pkg.dependencies || {}).vitest;
  if (!declared("@vitest/coverage-v8")) {
    if (!vitestSpec) {
      pkg.devDependencies.vitest = PINNED_VITEST;
      pkg.devDependencies["@vitest/coverage-v8"] = PINNED_VITEST;
    } else {
      const version = matchVitestVersion(vitestSpec);
      if (version) {
        pkg.devDependencies["@vitest/coverage-v8"] = version;
      } else {
        console.log(
          `Notice: skipped @vitest/coverage-v8: cannot match vitest "${vitestSpec}" to one exact version. Install the same version by hand.`,
        );
      }
    }
  }

  if (!existed || JSON.stringify(pkg) !== before) {
    const eol = !existed || original.endsWith("\n") ? "\n" : "";
    fs.writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}${eol}`);
    console.log(
      existed
        ? "Updated package.json (added missing scripts and devDependencies; rewrote only exact old kit defaults)."
        : "Created package.json.",
    );
  } else {
    console.log("package.json already has everything; not rewritten.");
  }
}

/**
 * Keeps one managed block in .gitignore with the kit's own lines. The block is
 * replaced in place when present and appended once otherwise; every other line
 * of the project's .gitignore is left exactly as it was.
 */
function ensureGitignoreBlock() {
  const gitignorePath = path.join(root, ".gitignore");
  const original = fs.existsSync(gitignorePath)
    ? fs.readFileSync(gitignorePath, "utf8")
    : "";
  const block = [GITIGNORE_BEGIN, ...GITIGNORE_LINES, GITIGNORE_END].join("\n");
  const start = original.indexOf(GITIGNORE_BEGIN);
  const endMarker = original.indexOf(GITIGNORE_END, start);
  let next;
  if (start !== -1 && endMarker !== -1) {
    next = `${original.slice(0, start)}${block}${original.slice(endMarker + GITIGNORE_END.length)}`;
  } else {
    const separator =
      original === "" || original.endsWith("\n\n")
        ? ""
        : original.endsWith("\n")
          ? "\n"
          : "\n\n";
    next = `${original}${separator}${block}\n`;
  }
  if (next === original) {
    console.log(".gitignore managed block is up to date.");
    return;
  }
  fs.writeFileSync(gitignorePath, next);
  console.log("Updated the managed block in .gitignore.");
}

/**
 * Writes .compliance/MANIFEST.json: what the kit owns outside .compliance/ and
 * what setup changes in the project. Rewritten only when the content differs.
 */
function ensureManifest() {
  const manifestPath = path.join(kitDir, "MANIFEST.json");
  let version = "unknown";
  try {
    version = fs.readFileSync(path.join(kitDir, "VERSION"), "utf8").trim();
  } catch {
    // no VERSION file in this copy of the kit
  }
  const manifest = {
    version,
    files: [...KIT_FILES_OUTSIDE].sort(),
    setupWrites: adopt ? ["package.json", ".gitignore"] : [".gitignore"],
    packageJson: {
      scripts: [
        ...Object.keys(complianceScripts),
        ...Object.keys(plainScripts),
      ],
      scriptsAngularOnly: Object.keys(angularScripts),
      devDependencies: Object.keys(devDependencies),
      devDependenciesAngularOnly: Object.keys(angularDevDependencies),
      devDependenciesVitest: ["vitest", "@vitest/coverage-v8"],
    },
    gitignoreBlock: [GITIGNORE_BEGIN, ...GITIGNORE_LINES, GITIGNORE_END],
    gitConfig: { "core.hooksPath": HOOKS_PATH },
  };
  const next = `${JSON.stringify(manifest, null, 2)}\n`;
  const current = fs.existsSync(manifestPath)
    ? fs.readFileSync(manifestPath, "utf8")
    : null;
  if (current === next) {
    console.log(`${KIT_DIR_NAME}/MANIFEST.json is up to date.`);
    return;
  }
  fs.writeFileSync(manifestPath, next);
  console.log(`Wrote ${KIT_DIR_NAME}/MANIFEST.json.`);
}

/** Root files from the previous layout that now also exist under .compliance/. */
function reportStaleLegacyFiles() {
  const legacy = [
    ["compliance_setup.js", "setup.js"],
    ["tools", "tools"],
    ["eslint.config.js", "eslint.config.js"],
    ["vitest.config.js", "vitest.config.js"],
    [".prettierrc.json", ".prettierrc.json"],
    [".prettierignore", ".prettierignore"],
    [".gitleaks.toml", ".gitleaks.toml"],
    [".semgrep.yml", ".semgrep.yml"],
    [".dependency-cruiser.cjs", ".dependency-cruiser.cjs"],
    ["compliance.profile.json", "compliance.profile.json"],
    ["coverage-baseline.json", "coverage-baseline.json"],
    [".githooks", "githooks"],
  ];
  const stale = legacy
    .filter(
      ([old, current]) =>
        fs.existsSync(path.join(root, old)) &&
        fs.existsSync(path.join(kitDir, current)),
    )
    .map(([old]) => old);
  if (stale.length > 0) {
    console.log(
      `Notice: these root files also exist under ${KIT_DIR_NAME}/ and were left untouched. Delete them yourself if an older kit installed them: ${stale.join(", ")}.`,
    );
  }
}

function run(command, args, cwd = root) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  let executable = command;
  let executableArgs = args;

  if (process.platform === "win32" && command === "npm") {
    const npmCli =
      process.env.npm_execpath ||
      path.join(
        path.dirname(process.execPath),
        "node_modules",
        "npm",
        "bin",
        "npm-cli.js",
      );
    if (!fs.existsSync(npmCli)) {
      throw new Error(`Unable to locate npm CLI: ${npmCli}`);
    }
    executable = process.execPath;
    executableArgs = [npmCli, ...args];
  }

  const result = spawnSync(executable, executableArgs, {
    cwd,
    stdio: "inherit",
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}`,
    );
  }
}

/** npm install in the kit folder, then the non-npm tool download. */
function installKitModules() {
  run("npm", ["install", "--legacy-peer-deps"], kitDir);
  run(process.execPath, [`${KIT_DIR_NAME}/tools/install.js`]);
}

/** True when the old root .githooks folder was installed by the kit (or is absent). */
function legacyHooksAreKit() {
  const preCommit = path.join(root, LEGACY_HOOKS_PATH, "pre-commit");
  if (!fs.existsSync(preCommit)) return true;
  return fs.readFileSync(preCommit, "utf8").includes("compliance-check.js");
}

function setupHooks() {
  const gitCheck = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });

  if (gitCheck.error) {
    throw gitCheck.error;
  }
  if (gitCheck.status !== 0) {
    if (gitCheck.stderr.includes("not a git repository")) {
      console.log(
        "Skipping Git hooks setup: this directory is not a Git repository.",
      );
      configureNestedRepoHooks();
      return;
    }
    throw new Error(
      gitCheck.stderr.trim() || "Unable to check Git repository.",
    );
  }

  const hooksDir = path.join(kitDir, "githooks");
  if (!fs.existsSync(hooksDir)) {
    throw new Error(`Git hooks directory not found: ${hooksDir}`);
  }

  // Point core.hooksPath at the kit's hooks only when it is unset, already ours,
  // or the old kit location; a project's own hooks path is never replaced.
  const current = spawnSync("git", ["config", "--get", "core.hooksPath"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  const currentPath = current.status === 0 ? current.stdout.trim() : "";
  const ours =
    currentPath === "" ||
    currentPath === HOOKS_PATH ||
    (currentPath === LEGACY_HOOKS_PATH && legacyHooksAreKit());
  if (ours) {
    const gitConfig = spawnSync(
      "git",
      ["config", "core.hooksPath", HOOKS_PATH],
      {
        cwd: root,
        windowsHide: true,
      },
    );
    if (gitConfig.error) {
      throw gitConfig.error;
    }
    if (gitConfig.status !== 0) {
      throw new Error(
        `git config core.hooksPath failed with exit code ${gitConfig.status}`,
      );
    }
    console.log(`Configured Git hooks path (${HOOKS_PATH}) and permissions.`);
  } else {
    console.log(
      `Notice: core.hooksPath is "${currentPath}", not the kit's; left unchanged. Set it to ${HOOKS_PATH} to enable the kit's Git hooks.`,
    );
  }

  for (const file of fs.readdirSync(hooksDir)) {
    fs.chmodSync(path.join(hooksDir, file), 0o755);
  }

  configureNestedRepoHooks();
}

const NESTED_SKIP_DIRS = new Set([
  "node_modules",
  ".compliance",
  "compliance",
  ".cursor",
  "cursor",
  ".git",
]);

/** Git repos below the kit root. Skips node_modules and the kit folders. */
function findNestedGitRepos(start) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (NESTED_SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (fs.existsSync(path.join(full, ".git"))) found.push(full);
      walk(full);
    }
  };
  walk(start);
  return found.sort();
}

/**
 * Point each nested repo at this kit's githooks. A different core.hooksPath
 * is left unchanged. Prints one line per repo: set, already set, or skipped.
 */
function configureNestedRepoHooks() {
  const repos = findNestedGitRepos(root);
  if (repos.length === 0) return;
  const hooksDir = path.join(kitDir, "githooks");
  if (!fs.existsSync(hooksDir)) {
    throw new Error(`Git hooks directory not found: ${hooksDir}`);
  }
  const hooksPath = fs.realpathSync(hooksDir);
  for (const repo of repos) {
    const current = spawnSync(
      "git",
      ["-C", repo, "config", "--local", "--get", "core.hooksPath"],
      { encoding: "utf8", windowsHide: true },
    );
    if (current.error) throw current.error;
    const currentPath = current.status === 0 ? current.stdout.trim() : "";
    if (currentPath === hooksPath) {
      console.log(`already set ${repo}`);
      continue;
    }
    if (currentPath !== "") {
      console.log(
        `skipped ${repo}: core.hooksPath is "${currentPath}", not the kit's`,
      );
      continue;
    }
    const set = spawnSync(
      "git",
      ["-C", repo, "config", "--local", "core.hooksPath", hooksPath],
      { encoding: "utf8", windowsHide: true },
    );
    if (set.error) throw set.error;
    if (set.status !== 0) {
      throw new Error(
        `git config core.hooksPath failed for ${repo} with exit code ${set.status}`,
      );
    }
    console.log(`set ${repo}`);
  }
}

/** The kit folder must sit directly under the working directory. */
function assertRunFromProjectRoot() {
  const real = (target) => {
    try {
      return fs.realpathSync(target);
    } catch {
      return path.resolve(target);
    }
  };
  if (
    !KIT_DIR_NAMES.has(path.basename(kitDir)) ||
    real(path.dirname(kitDir)) !== real(root)
  ) {
    throw new Error(
      `run this from the project root that contains ${KIT_DIR_NAME}/ (cwd is ${root})`,
    );
  }
}

if (process.argv.includes("--hooks")) {
  try {
    assertRunFromProjectRoot();
    configureNestedRepoHooks();
  } catch (error) {
    console.error(`Git hooks setup failed: ${error.message}`);
    process.exitCode = 1;
  }
} else if (process.argv[2] === "--setup-hooks") {
  try {
    assertRunFromProjectRoot();
    setupHooks();
  } catch (error) {
    console.error(`Git hooks setup failed: ${error.message}`);
    process.exitCode = 1;
  }
} else {
  try {
    assertRunFromProjectRoot();
    if (isMultiRepo()) {
      if (fs.existsSync(packagePath)) {
        throw new Error(
          "--multi-repo needs a root without package.json; this root has one (monorepo mode).",
        );
      }
      console.log(
        "Multi-repo mode: no root package.json is created or edited.",
      );
      installKitDependencies();
      ensureGitignoreBlock();
      if (noInstall) {
        console.log("--no-install: skipped npm install and tool download.");
      } else {
        installKitModules();
        console.log(
          "Skipped tools/verify.js: it audits the root package.json, which multi-repo mode does not have.",
        );
      }
      setupHooks();
    } else if (adopt) {
      ensureProfile();
      migrateRootFile("coverage-baseline.json");
      updatePackageJson();
      ensureGitignoreBlock();
      ensureManifest();
      if (noInstall) {
        console.log(
          "--no-install: skipped npm install, tool download and verify.",
        );
        setupHooks();
      } else {
        run("npm", ["install", "--legacy-peer-deps"]);
        setupHooks();
        run(process.execPath, [`${KIT_DIR_NAME}/tools/install.js`]);
        run(process.execPath, [`${KIT_DIR_NAME}/tools/verify.js`]);
      }
    } else {
      ensureProfile();
      migrateRootFile("coverage-baseline.json");
      if (hasAdoptedLayout()) {
        console.log(
          "adopted layout detected: kit scripts in package.json were left alone (nothing added, nothing removed). Use --adopt to keep them in sync.",
        );
      }
      console.log(
        "Default mode: package.json and node_modules of the project are not created or edited.",
      );
      installKitDependencies();
      ensureGitignoreBlock();
      ensureManifest();
      if (noInstall) {
        console.log("--no-install: skipped npm install and tool download.");
        setupHooks();
      } else {
        installKitModules();
        setupHooks();
        console.log(
          `Skipped tools/verify.js: run it with node ${KIT_DIR_NAME}/tools/run.js tools:verify once the project has a lockfile.`,
        );
      }
    }
    reportStaleLegacyFiles();
    console.log("\nCompliance setup completed successfully.");
  } catch (error) {
    console.error(`\nCompliance setup failed: ${error.message}`);
    process.exitCode = 1;
  }
}
