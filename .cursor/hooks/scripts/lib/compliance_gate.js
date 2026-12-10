const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  findSecrets,
  findRawSql,
  findAuthBypass,
  findCorsWildcard,
  findEvalOnInput,
  findPiiLogging,
  findDestructiveSql,
  findCommandInjection,
  findInsecureDeserialization,
  redactSensitive,
} = require("./patterns");
const { isHookEnabled } = require("./hook_toggle");
const {
  isProtectedFrameworkPath,
  hasFrameworkApproval,
} = require("./framework_paths");
const { isValidWaiver, findFileWaiver } = require("./waivers");
const { requiresTest, isTestFile, siblingTests } = require("./test_scope");

const DEPENDENCY_KEYS = ["dependencies", "devDependencies"];

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function runGit(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return result.stdout || "";
}

function runGitChecked(args, cwd) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return { stdout: result.stdout || "", status: result.status };
}

function getAddedLines(diffText, now = new Date()) {
  return (diffText || "")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .filter((line) => !isValidWaiver(line, now));
}

function isPackageJson(file) {
  return String(file).replace(/\\/g, "/").split("/").pop() === "package.json";
}

/**
 * True when two package.json texts differ only in DEPENDENCY_KEYS.
 * Unparseable, added, or deleted files are never dependency-only.
 */
function isDependencyOnlyChange(baseText, headText) {
  let base;
  let head;
  try {
    base = JSON.parse(baseText);
    head = JSON.parse(headText);
  } catch {
    return false;
  }
  if (!base || !head || typeof base !== "object" || typeof head !== "object") {
    return false;
  }
  const keys = new Set([...Object.keys(base), ...Object.keys(head)]);
  return [...keys]
    .filter((key) => !DEPENDENCY_KEYS.includes(key))
    .every((key) => JSON.stringify(base[key]) === JSON.stringify(head[key]));
}

/**
 * options.ci: protected-path changes become CRITICAL and env approval is
 * ignored (approval in CI is CODEOWNERS review). options.dependencyOnlyFiles:
 * package.json paths whose change is dependency-only; those stay warnings.
 */
function evaluate(diffText, files, options = {}) {
  const { ci = false, now = new Date(), dependencyOnlyFiles = new Set() } =
    options;
  const findings = [];
  const addedLines = getAddedLines(diffText, now);

  for (const line of addedLines) {
    if (findSecrets(line).length > 0) {
      findings.push(
        `Possible hardcoded secret: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findRawSql(line).length > 0) {
      findings.push(
        `Possible raw/concatenated SQL: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findAuthBypass(line).length > 0) {
      findings.push(
        `Possible auth bypass / disabled auth check: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findEvalOnInput(line).length > 0) {
      findings.push(
        `Possible eval()/Function() on untrusted input: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findCorsWildcard(line).length > 0) {
      findings.push(
        `Possible permissive CORS wildcard: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findPiiLogging(line).length > 0) {
      findings.push(
        `Possible PII/secret value being logged: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findDestructiveSql(line).length > 0) {
      findings.push(
        `Destructive SQL (DROP/TRUNCATE/unscoped DELETE) — confirm this was reviewed: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findCommandInjection(line).length > 0) {
      findings.push(
        `Possible command injection (exec/spawn with concatenated input): ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
    if (findInsecureDeserialization(line).length > 0) {
      findings.push(
        `Possible insecure deserialization: ${redactSensitive(line.slice(1).trim().slice(0, 120))}`,
      );
    }
  }

  for (const file of files || []) {
    if (
      ["migrations/", "alembic/versions/", "/migrate/"].some((marker) =>
        file.includes(marker),
      )
    ) {
      findings.push(
        `${file} is a migration file — confirm migration-safety review was done.`,
      );
    }
    if (ci && isProtectedFrameworkPath(file)) {
      if (isPackageJson(file) && dependencyOnlyFiles.has(file)) {
        findings.push(
          `${file} changed dependencies only — requires CODEOWNERS review.`,
        );
      } else {
        findings.push(
          `Protected compliance path changed: ${file} — requires CODEOWNERS review and an approved override to merge.`,
        );
      }
    } else if (
      isProtectedFrameworkPath(file) &&
      !hasFrameworkApproval(process.env, "")
    ) {
      findings.push(
        `${file} is a compliance-framework file — set COMPLIANCE_FRAMEWORK_OK=1 or add Framework-Edit: approved.`,
      );
    }
  }

  return findings;
}

/** Parses `git diff --name-status` rows into [{ status: "A"|"M"|"D", file }]. */
function parseNameStatus(text) {
  return (text || "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => {
      const parts = row.split("\t");
      // Renames/copies list old then new path; the new path is the change.
      return { status: parts[0][0], file: parts[parts.length - 1] };
    });
}

/**
 * CI test-required check. Every added/modified source in scope needs a
 * sibling spec/test in the same diff, or any changed file under tests/, or a
 * valid file-level compliance:no-test waiver. Deleted files need nothing.
 * readHead(file) returns the file's text at HEAD.
 */
function findMissingTests(changes, readHead, now = new Date()) {
  const live = changes.filter((change) => change.status !== "D");
  const changed = new Set(live.map((change) => change.file));
  const anyUnderTests = live.some(
    (change) => isTestFile(change.file) && change.file.startsWith("tests/"),
  );
  const findings = [];
  for (const { file } of live) {
    if (!requiresTest(file)) continue;
    if (anyUnderTests || siblingTests(file).some((test) => changed.has(test))) continue;
    const waiver = findFileWaiver(readHead(file), now);
    if (waiver && waiver.status === "valid") continue;
    const why = waiver ? ` (compliance:no-test waiver is ${waiver.status})` : "";
    findings.push(`Missing test: ${file} changed without a test in the same diff${why}.`);
  }
  return findings;
}

const KIT_DIR_NAMES = [".compliance", "compliance"];

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Kit folder beside this file, same walk the githooks use from their own
 * path: lib -> scripts -> hooks -> .cursor|cursor, then a sibling kit folder.
 */
function kitDirBesideThisFile() {
  let script;
  try {
    script = fs.realpathSync(__filename);
  } catch {
    return null;
  }
  const libDir = path.dirname(script);
  if (path.basename(libDir) !== "lib") return null;
  const scriptsDir = path.dirname(libDir);
  if (path.basename(scriptsDir) !== "scripts") return null;
  const hooksDir = path.dirname(scriptsDir);
  if (path.basename(hooksDir) !== "hooks") return null;
  const cursorDir = path.dirname(hooksDir);
  const cursorName = path.basename(cursorDir);
  if (cursorName !== ".cursor" && cursorName !== "cursor") return null;
  const kitRoot = path.dirname(cursorDir);
  for (const name of KIT_DIR_NAMES) {
    const kitDir = path.join(kitRoot, name);
    if (fs.existsSync(kitDir)) return kitDir;
  }
  return null;
}

function hasLocalProfile(root) {
  return [
    path.join(root, ".compliance", "compliance.profile.json"),
    path.join(root, "compliance.profile.json"),
  ].some((file) => fs.existsSync(file));
}

/** Per-app file first, then the shared kit profile. */
function hasKitProfile(kitDir, root) {
  const app = path.basename(path.resolve(root));
  return [
    path.join(kitDir, "profiles", `${app}.json`),
    path.join(kitDir, "compliance.profile.json"),
  ].some((file) => fs.existsSync(file));
}

function kitIsInsideProject(root, kitDir) {
  if (KIT_DIR_NAMES.some((name) => fs.existsSync(path.join(root, name)))) {
    return true;
  }
  return Boolean(kitDir && isInside(kitDir, root));
}

/**
 * CI: a project with a src/ folder must track .compliance/compliance.profile.json
 * (a legacy root file still counts). A missing file would silently mean
 * "generic" (no layer rules), so it fails. When the kit folder is outside
 * this checkout, profiles/<app>.json in that kit wins, then the kit's shared
 * compliance.profile.json.
 */
function findMissingProfile(root) {
  const hasSrc = fs.existsSync(path.join(root, "src"));
  if (!hasSrc) return [];
  const finding = [
    'Missing compliance profile: src/ exists but .compliance/compliance.profile.json is absent — add {"profile": "angular" | "express" | "generic"} (CODEOWNERS-reviewed).',
  ];
  const kitDir = kitDirBesideThisFile();
  // Kit lives in this checkout: the two in-repo paths only, as before.
  if (kitIsInsideProject(root, kitDir)) {
    return hasLocalProfile(root) ? [] : finding;
  }
  if (hasLocalProfile(root) || (kitDir && hasKitProfile(kitDir, root))) return [];
  return finding;
}

// Severity is decided by the finding's own prefix, never by searching the
// message body (which contains the offending source line and could match anything).
const CRITICAL_PREFIXES = [
  "Possible hardcoded secret",
  "Possible raw/concatenated SQL",
  "Possible auth bypass",
  "Possible eval()",
  "Possible command injection",
  "Possible insecure deserialization",
  "Protected compliance path changed",
  "Missing test",
  "Missing compliance profile",
];

function classify(findings) {
  const critical = findings.filter((message) =>
    CRITICAL_PREFIXES.some((prefix) => message.startsWith(prefix)),
  );
  const warning = findings.filter((message) => !critical.includes(message));
  return { critical, warning };
}

function collectDiffAndFiles(diffArgs, nameOnlyArgs, cwd) {
  const diffText = runGit(diffArgs, cwd);
  const files = runGit(nameOnlyArgs, cwd)
    .split(/\r?\n/)
    .map((f) => f.trim())
    .filter(Boolean);
  return { diffText, files };
}

function printFindings(critical, warning) {
  if (critical.length > 0) {
    process.stderr.write("Blocked by commit compliance policy.\n");
    for (const item of critical) process.stderr.write(`- ${item}\n`);
  }
  if (warning.length > 0) {
    process.stderr.write("Compliance warning(s):\n");
    for (const item of warning) process.stderr.write(`- ${item}\n`);
  }
}

function runPreCommit() {
  const cwd = process.cwd();
  const staged = collectDiffAndFiles(
    ["diff", "--cached"],
    ["diff", "--cached", "--name-only"],
    cwd,
  );
  const unstaged = collectDiffAndFiles(["diff"], ["diff", "--name-only"], cwd);

  const diffText = `${staged.diffText}\n${unstaged.diffText}`;
  const files = [...new Set([...staged.files, ...unstaged.files])];

  const findings = [...new Set(evaluate(diffText, files))];
  if (findings.length === 0) {
    process.exit(0);
  }

  const { critical, warning } = classify(findings);
  printFindings(critical, warning);

  process.exit(critical.length > 0 ? 1 : 0);
}

function isCiPullRequest() {
  return (
    process.env.GITHUB_EVENT_NAME === "pull_request" ||
    process.env.BUILD_REASON === "PullRequest"
  );
}

function ciBaseRef() {
  if (process.env.COMPLIANCE_BASE_REF) return process.env.COMPLIANCE_BASE_REF;
  const target = process.env.SYSTEM_PULLREQUEST_TARGETBRANCH;
  if (target) return `origin/${String(target).replace(/^refs\/heads\//, "")}`;
  return "main";
}

function runCi() {
  const cwd = process.cwd();
  const baseRef = ciBaseRef();

  const resolved = runGitChecked(
    ["rev-parse", "--verify", `${baseRef}^{commit}`],
    cwd,
  );
  if (resolved.status !== 0) {
    process.stderr.write(
      `Unable to resolve compliance base ref "${baseRef}". Failing closed.\n`,
    );
    process.exit(2);
  }

  // PR: HEAD is GitHub's merge ref, so its first parent is the base tip the PR
  // was merged onto. `baseRef..HEAD` would also blame the PR for base commits
  // made after the PR's recorded base. Push: diff against the given base.
  let diffBase = baseRef;
  if (isCiPullRequest()) {
    const parents = runGitChecked(["rev-list", "--parents", "-n", "1", "HEAD"], cwd)
      .stdout.trim()
      .split(/\s+/);
    if (parents.length < 3) {
      process.stderr.write(
        "Pull request mode expects HEAD to be a merge commit (the PR merge ref). Failing closed.\n",
      );
      process.exit(2);
    }
    diffBase = "HEAD^1";
  }

  // --text: a `-diff`/`binary` attribute must not hide added lines from the scan.
  const diffResult = runGitChecked(
    ["diff", "--text", `${diffBase}..HEAD`],
    cwd,
  );
  if (diffResult.status !== 0) {
    process.stderr.write(
      `Unable to diff against base ref "${diffBase}". Failing closed.\n`,
    );
    process.exit(2);
  }

  const filesResult = runGitChecked(
    ["diff", "--name-only", `${diffBase}..HEAD`],
    cwd,
  );
  const files = filesResult.stdout
    .split(/\r?\n/)
    .map((f) => f.trim())
    .filter(Boolean);

  const dependencyOnlyFiles = new Set(
    files.filter((file) => {
      if (!isPackageJson(file)) return false;
      const base = runGitChecked(["show", `${diffBase}:${file}`], cwd);
      const head = runGitChecked(["show", `HEAD:${file}`], cwd);
      return (
        base.status === 0 &&
        head.status === 0 &&
        isDependencyOnlyChange(base.stdout, head.stdout)
      );
    }),
  );

  const statusResult = runGitChecked(
    ["diff", "--name-status", "-M", `${diffBase}..HEAD`],
    cwd,
  );
  if (statusResult.status !== 0) {
    process.stderr.write(
      `Unable to list changed files against base ref "${diffBase}". Failing closed.\n`,
    );
    process.exit(2);
  }
  const missingTests = findMissingTests(
    parseNameStatus(statusResult.stdout),
    (file) => runGitChecked(["show", `HEAD:${file}`], cwd).stdout,
  );

  const findings = [
    ...new Set([
      ...evaluate(diffResult.stdout, files, { ci: true, dependencyOnlyFiles }),
      ...missingTests,
      ...findMissingProfile(cwd),
    ]),
  ];
  if (findings.length === 0) {
    process.exit(0);
  }

  const { critical, warning } = classify(findings);
  printFindings(critical, warning);

  process.exit(critical.length > 0 ? 1 : 0);
}

async function runShellHook() {
  if (!isHookEnabled("compliance_gate")) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  const raw = await readStdin();
  let payload = {};
  try {
    payload = JSON.parse(raw || "{}") || {};
  } catch {
    payload = {};
  }

  const command = String(payload.command || "").trim();
  const gitCommitPattern =
    /\bgit(?:\s+(?:-[cC]\s+\S+|--[\w-]+(?:=\S+)?|-\w))*\s+commit\b/i;

  if (!gitCommitPattern.test(command)) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  const diffText = `${runGit(["diff", "--cached"], process.cwd())}\n${runGit(["diff"], process.cwd())}`;
  const files = (
    runGit(["diff", "--cached", "--name-only"], process.cwd()) +
    "\n" +
    runGit(["diff", "--name-only"], process.cwd())
  )
    .split(/\r?\n/)
    .map((f) => f.trim())
    .filter(Boolean);

  const findings = [...new Set(evaluate(diffText, files))];

  if (findings.length === 0) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  const { critical, warning } = classify(findings);

  if (critical.length > 0) {
    process.stdout.write(
      JSON.stringify({
        permission: "deny",
        user_message: `Blocked by commit compliance policy.\n${critical.map((item) => `- ${item}`).join("\n")}`,
        agent_message:
          "Fix the sensitive, raw SQL, auth-bypass, or eval-on-input issue before continuing the commit.",
      }),
    );
    return;
  }

  process.stdout.write(
    JSON.stringify({
      permission: "allow",
      user_message: `Commit allowed with warning(s):\n${warning.map((item) => `- ${item}`).join("\n")}`,
    }),
  );
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--pre-commit")) {
    runPreCommit();
    return;
  }

  if (args.includes("--ci")) {
    runCi();
    return;
  }

  await runShellHook();
}

if (require.main === module) {
  main();
}

module.exports = {
  getAddedLines,
  evaluate,
  classify,
  isDependencyOnlyChange,
  findMissingTests,
  findMissingProfile,
  parseNameStatus,
};
