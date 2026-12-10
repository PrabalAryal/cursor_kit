/* eslint-disable @typescript-eslint/explicit-function-return-type */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  evaluate,
  classify,
  isDependencyOnlyChange,
} = require("../../.cursor/hooks/scripts/lib/compliance_gate");
const { parseWaiver } = require("../../.cursor/hooks/scripts/lib/waivers");
const {
  isProtectedFrameworkPath,
} = require("../../.cursor/hooks/scripts/lib/framework_paths");

const SCRIPTS = path.resolve(__dirname, "../../.cursor/hooks/scripts");
const GATE = path.join(SCRIPTS, "lib/compliance_gate.js");
const REPORT = path.join(SCRIPTS, "waiver-report.js");

// Built at runtime so waiver-report.js does not list these fixtures.
const MARK = `compliance${":"}ignore`;
const NOW = new Date("2026-11-16T12:00:00Z");
const SECRET = `+ const apiKey = "sk_${"live"}_4eC39HqLyjWDarjtT1";`;

/**
 * Runs `fn(repo)` in a throwaway git repo, always cleaning up.
 * `repo.write(name, text)` writes a fixed fixture name under the temp dir.
 */
function withRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p0-"));
  const git = (...args) =>
    spawnSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: dir, encoding: "utf8" },
    );
  const repo = {
    dir,
    git,
    write(name, text) {
      const target = path.join(dir, name);
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed fixture names under a mkdtemp dir
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed fixture names under a mkdtemp dir
      fs.writeFileSync(target, text);
      git("add", name);
    },
    commit(message) {
      git("commit", "-q", "-m", message);
      return git("rev-parse", "HEAD").stdout.trim();
    },
  };
  try {
    git("init", "-q");
    // Untracked on purpose: present for the CI profile check, never in a diff.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed name under a mkdtemp dir
    fs.mkdirSync(path.join(dir, ".compliance"));
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed name under a mkdtemp dir
    fs.writeFileSync(
      path.join(dir, ".compliance", "compliance.profile.json"),
      '{"profile":"generic"}\n',
    );
    return fn(repo);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Commits `baseFiles`, then `headFiles`, and runs the real `--ci` gate. */
function runCiGate(baseFiles, headFiles, extraEnv = {}) {
  return withRepo((repo) => {
    for (const [name, text] of Object.entries(baseFiles)) {
      repo.write(name, text);
    }
    const baseSha = repo.commit("base");
    for (const [name, text] of Object.entries(headFiles)) {
      repo.write(name, text);
    }
    repo.commit("head");
    return runGate(repo, ciEnv(baseSha, extraEnv));
  });
}

/** Ambient CI variables must not leak into the gate under test. */
function ciEnv(baseRef, extraEnv = {}) {
  const env = { ...process.env, COMPLIANCE_BASE_REF: baseRef, ...extraEnv };
  for (const key of [
    "COMPLIANCE_FRAMEWORK_OK",
    "GITHUB_EVENT_NAME",
    "BUILD_REASON",
    "SYSTEM_PULLREQUEST_TARGETBRANCH",
  ]) {
    if (extraEnv[key] === undefined) delete env[key];
  }
  return env;
}

function runGate(repo, env) {
  return spawnSync(process.execPath, [GATE, "--ci"], {
    cwd: repo.dir,
    encoding: "utf8",
    env,
  });
}

const pkg = (patch = {}) =>
  JSON.stringify(
    {
      name: "app",
      scripts: { test: "vitest run" },
      engines: { node: ">=20" },
      dependencies: { a: "1.0.0" },
      devDependencies: { b: "1.0.0" },
      ...patch,
    },
    null,
    2,
  );

describe("waiver parsing", () => {
  const status = (rest) => parseWaiver(`x // ${MARK} ${rest}`, NOW).status;

  it("returns null when there is no marker", () => {
    expect(parseWaiver("const a = 1;", NOW)).toBeNull();
  });

  it.each([
    ["", "malformed"],
    ["abc", "malformed"],
    ["test fixture", "malformed"],
    ["sec-123 2026-12-01", "malformed"],
    ["SEC 2026-12-01", "malformed"],
    ["SEC-123", "malformed"],
    ["SEC-123 2026-02-30", "malformed"],
    ["SEC-123 2026-13-01", "malformed"],
    ["SEC-123 12/01/2026", "malformed"],
    ["SEC-123 2026-11-15", "expired"],
    ["SEC-123 2026-11-16", "valid"],
    ["SEC-123 2026-12-01 reason text", "valid"],
    ["AB2-9 2027-02-14", "valid"],
    ["SEC-123 2027-02-15", "too-far"],
  ])("%j -> %s", (rest, expected) => {
    expect(status(rest)).toBe(expected);
  });

  it("captures ticket, expiry and reason", () => {
    expect(
      parseWaiver(`x // ${MARK} SEC-1 2026-12-01 known fixture`, NOW),
    ).toEqual({
      ticket: "SEC-1",
      expires: "2026-12-01",
      reason: "known fixture",
      status: "valid",
    });
  });
});

describe("compliance_gate waivers", () => {
  const critical = (line) =>
    classify(evaluate(line, [], { now: NOW })).critical;

  it("only a valid waiver suppresses a critical finding", () => {
    expect(critical(SECRET)).toHaveLength(1);
    expect(critical(`${SECRET} // ${MARK} abc`)).toHaveLength(1);
    expect(critical(`${SECRET} // ${MARK} SEC-1 2026-01-01 old`)).toHaveLength(
      1,
    );
    expect(critical(`${SECRET} // ${MARK} SEC-1 2027-06-01 far`)).toHaveLength(
      1,
    );
    expect(critical(`${SECRET} // ${MARK} SEC-1 2026-12-01 ok`)).toHaveLength(
      0,
    );
  });

  it("a waiver covers only its own line", () => {
    const diff = `${SECRET} // ${MARK} SEC-1 2026-12-01 ok\n${SECRET}`;
    expect(critical(diff)).toHaveLength(1);
  });
});

describe("framework_paths: P0 protected files", () => {
  it.each([
    "eslint.config.js",
    "eslint.config.mjs",
    "package.json",
    "projects/lib/package.json",
    "vitest.config.js",
    "vitest.config.ts",
    ".semgrepignore",
    ".prettierignore",
    ".cursorignore",
    "angular.json",
    "tsconfig.json",
    "tsconfig.app.json",
    "tsconfig.spec.json",
    "projects/lib/tsconfig.lib.json",
  ])("protects %s", (file) => {
    expect(isProtectedFrameworkPath(file)).toBe(true);
  });

  it.each([
    "src/app/app.component.ts",
    "src/tsconfig.json.bak",
    "src/mytsconfig.json",
    "docs/package.json.md",
    "node_modules/foo/package.json",
    "node_modules/foo/tsconfig.json",
  ])("does not protect %s", (file) => {
    expect(isProtectedFrameworkPath(file)).toBe(false);
  });
});

function withFrameworkOk(value, fn) {
  const saved = process.env.COMPLIANCE_FRAMEWORK_OK;
  if (value === undefined) delete process.env.COMPLIANCE_FRAMEWORK_OK;
  else process.env.COMPLIANCE_FRAMEWORK_OK = value;
  try {
    fn();
  } finally {
    if (saved === undefined) delete process.env.COMPLIANCE_FRAMEWORK_OK;
    else process.env.COMPLIANCE_FRAMEWORK_OK = saved;
  }
}

describe("compliance_gate: protected paths in CI vs local", () => {
  it("local mode keeps protected-path changes as warnings", () => {
    withFrameworkOk(undefined, () => {
      const result = classify(evaluate("", ["eslint.config.js"]));
      expect(result.critical).toHaveLength(0);
      expect(result.warning).toHaveLength(1);
    });
    withFrameworkOk("1", () => {
      expect(evaluate("", ["eslint.config.js"])).toHaveLength(0);
    });
  });

  it("CI mode makes protected-path changes critical, ignoring env approval", () => {
    withFrameworkOk("1", () => {
      const result = classify(
        evaluate("", ["eslint.config.js", "src/a.ts"], { ci: true }),
      );
      expect(result.critical).toEqual([
        expect.stringMatching(
          /^Protected compliance path changed: eslint\.config\.js/,
        ),
      ]);
    });
  });

  it("CI mode: dependency-only package.json change is a warning", () => {
    const deps = new Set(["package.json"]);
    const depOnly = classify(
      evaluate("", ["package.json"], { ci: true, dependencyOnlyFiles: deps }),
    );
    expect(depOnly.critical).toHaveLength(0);
    expect(depOnly.warning).toHaveLength(1);
    const other = classify(evaluate("", ["package.json"], { ci: true }));
    expect(other.critical).toHaveLength(1);
  });
});

describe("isDependencyOnlyChange", () => {
  const base = {
    name: "app",
    scripts: { test: "vitest run", build: "ng build" },
    dependencies: { a: "1.0.0" },
    devDependencies: { b: "1.0.0" },
  };
  const json = (obj) => JSON.stringify(obj, null, 2);

  it("true when only dependencies/devDependencies change", () => {
    const head = {
      ...base,
      dependencies: { a: "2.0.0", c: "1.0.0" },
      devDependencies: {},
    };
    expect(isDependencyOnlyChange(json(base), json(head))).toBe(true);
  });

  it.each([
    ["scripts", { scripts: { test: "true", build: "ng build" } }],
    ["nested script key", { scripts: { ...base.scripts, postinstall: "x" } }],
    ["engines", { engines: { node: ">=18" } }],
    ["overrides", { overrides: { a: "0.0.1" } }],
    ["peerDependencies", { peerDependencies: { a: "*" } }],
  ])("false when %s changes", (_name, patch) => {
    expect(
      isDependencyOnlyChange(json(base), json({ ...base, ...patch })),
    ).toBe(false);
  });

  it("false for unparseable or missing content", () => {
    expect(isDependencyOnlyChange("{", json(base))).toBe(false);
    expect(isDependencyOnlyChange("", json(base))).toBe(false);
    expect(isDependencyOnlyChange("null", "null")).toBe(false);
  });
});

describe("compliance_gate --ci end to end (real git repo)", () => {
  it("ignores COMPLIANCE_FRAMEWORK_OK=1: protected change still exits 1", () => {
    const result = runCiGate(
      { "eslint.config.js": "export default [];\n" },
      { "eslint.config.js": "export default [{}];\n" },
      { COMPLIANCE_FRAMEWORK_OK: "1" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /Protected compliance path changed: eslint\.config\.js/,
    );
  });

  it("passes when no protected path changes", () => {
    const result = runCiGate(
      { "src/a.ts": "export const a = 1;\n" },
      { "src/a.ts": "export const a = 2;\n", "src/a.spec.ts": "export {};\n" },
    );
    expect(result.status).toBe(0);
  });

  it("package.json: dependency-only change warns and exits 0", () => {
    const result = runCiGate(
      { "package.json": pkg() },
      { "package.json": pkg({ dependencies: { a: "2.0.0", c: "1.0.0" } }) },
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/changed dependencies only/);
    expect(result.stderr).not.toMatch(/Blocked/);
  });

  it("package.json: devDependencies-only change warns and exits 0", () => {
    const result = runCiGate(
      { "package.json": pkg() },
      { "package.json": pkg({ devDependencies: { b: "9.0.0" } }) },
    );
    expect(result.status).toBe(0);
  });

  it.each([
    ["scripts", { scripts: { test: "true" } }],
    ["scripts (new key)", { scripts: { test: "vitest run", post: "x" } }],
    ["engines", { engines: { node: ">=18" } }],
    ["another key (name)", { name: "renamed" }],
    ["overrides", { overrides: { a: "0.0.1" } }],
  ])("package.json: %s change exits 1", (_name, patch) => {
    const result = runCiGate(
      { "package.json": pkg() },
      { "package.json": pkg(patch) },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /Protected compliance path changed: package\.json/,
    );
  });

  it("package.json: dependency change mixed with a scripts change exits 1", () => {
    const result = runCiGate(
      { "package.json": pkg() },
      {
        "package.json": pkg({
          dependencies: { a: "2.0.0" },
          scripts: { test: "true" },
        }),
      },
    );
    expect(result.status).toBe(1);
  });

  it("package.json: newly added file exits 1", () => {
    const result = runCiGate(
      { "src/a.ts": "export const a = 1;\n" },
      { "package.json": pkg() },
    );
    expect(result.status).toBe(1);
  });

  it("package.json: unparseable head exits 1", () => {
    const result = runCiGate(
      { "package.json": pkg() },
      { "package.json": "{ not json" },
    );
    expect(result.status).toBe(1);
  });

  it("nested package.json with dependency-only change exits 0", () => {
    const result = runCiGate(
      { "projects/lib/package.json": pkg() },
      {
        "projects/lib/package.json": pkg({ dependencies: { a: "3.0.0" } }),
      },
    );
    expect(result.status).toBe(0);
  });

  it("fails closed (exit 2) when the base ref does not resolve", () => {
    const result = runCiGate(
      { "src/a.ts": "export const a = 1;\n" },
      { "src/a.ts": "export const a = 2;\n" },
      { COMPLIANCE_BASE_REF: "does-not-exist" },
    );
    expect(result.status).toBe(2);
  });
});

describe("waiver-report.js", () => {
  const future = (days) =>
    new Date(Date.now() + days * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

  /** Runs the report in a throwaway git repo containing `files`. */
  function runReport(files) {
    return withRepo((repo) => {
      for (const [name, text] of Object.entries(files)) repo.write(name, text);
      return spawnSync(process.execPath, [REPORT], {
        cwd: repo.dir,
        encoding: "utf8",
      });
    });
  }

  it("lists active waivers and passes when none are expired", () => {
    const result = runReport({
      "a.ts": `const x = 1; // ${MARK} SEC-7 ${future(10)} fixture\n`,
      "b.ts": `const y = 1; // ${MARK} free text\n`,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/SEC-7 .* active .* a\.ts:1/);
    expect(result.stdout).toMatch(/ignored by gate \(malformed\).* b\.ts:1/);
  });

  it("fails on an expired waiver", () => {
    const result = runReport({
      "a.ts": `const x = 1; // ${MARK} SEC-8 2020-01-01 old\n`,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/SEC-8 .* EXPIRED .* a\.ts:1/);
  });

  it("passes with no waivers at all", () => {
    expect(runReport({ "a.ts": "const x = 1;\n" }).status).toBe(0);
  });

  it("still sees waivers in files marked `-diff` in .gitattributes", () => {
    const result = runReport({
      ".gitattributes": "*.ts -diff\n",
      "a.ts": `const x = 1; // ${MARK} SEC-9 2020-01-01 old\n`,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/SEC-9 .* EXPIRED .* a\.ts:1/);
  });
});

// Built at runtime: the file content carries the secret, this source does not.
const SECRET_SOURCE = `${SECRET.slice(2)}\n`;

describe("compliance_gate --ci: .gitattributes cannot hide added lines", () => {
  it("catches a secret in a file already marked `-diff` in the base", () => {
    const result = runCiGate(
      { ".gitattributes": "*.ts -diff\n", "src/a.ts": "export const a = 1;\n" },
      { "src/a.ts": SECRET_SOURCE },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Possible hardcoded secret/);
  });

  it("a PR that adds `*.ts -diff` is critical and its secret is still caught", () => {
    const result = runCiGate(
      { "src/a.ts": "export const a = 1;\n" },
      { ".gitattributes": "*.ts -diff\n", "src/a.ts": SECRET_SOURCE },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /Protected compliance path changed: \.gitattributes/,
    );
    expect(result.stderr).toMatch(/Possible hardcoded secret/);
  });
});

describe("framework_paths: attribute files", () => {
  it.each([
    ".gitattributes",
    "src/.gitattributes",
    ".git/info/attributes",
    "/repo/.git/info/attributes",
  ])("protects %s", (file) => {
    expect(isProtectedFrameworkPath(file)).toBe(true);
  });

  it.each(["docs/gitattributes.md", ".gitattributes.bak", "src/attributes"])(
    "does not protect %s",
    (file) => {
      expect(isProtectedFrameworkPath(file)).toBe(false);
    },
  );
});

describe("compliance_gate --ci: PR mode diffs HEAD^1..HEAD", () => {
  /** Mimics GitHub's PR merge ref: HEAD = merge(base tip, PR head). */
  function runOnMergeRef({ prFiles, mainFiles, event }) {
    return withRepo((repo) => {
      repo.write("src/a.ts", "export const a = 1;\n");
      repo.write("eslint.config.js", "export default [];\n");
      const staleBase = repo.commit("base");
      repo.git("checkout", "-q", "-b", "pr");
      for (const [name, text] of Object.entries(prFiles))
        repo.write(name, text);
      repo.commit("pr");
      repo.git("checkout", "-q", "-");
      for (const [name, text] of Object.entries(mainFiles)) {
        repo.write(name, text);
      }
      repo.commit("main moved after the PR was opened");
      repo.git("merge", "--no-ff", "-q", "-m", "merge", "pr");
      const extraEnv = event ? { GITHUB_EVENT_NAME: event } : {};
      return runGate(repo, ciEnv(staleBase, extraEnv));
    });
  }

  const benignPr = {
    "src/a.ts": "export const a = 2;\n",
    "src/a.spec.ts": "export {};\n",
  };
  const mainTouchesPolicy = { "eslint.config.js": "export default [{}];\n" };

  it("does not blame the PR for base-branch commits made after its base", () => {
    const result = runOnMergeRef({
      prFiles: benignPr,
      mainFiles: mainTouchesPolicy,
      event: "pull_request",
    });
    expect(result.status).toBe(0);
  });

  it("push mode is unchanged: diffs base..HEAD", () => {
    const result = runOnMergeRef({
      prFiles: benignPr,
      mainFiles: mainTouchesPolicy,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/eslint\.config\.js/);
  });

  it("still catches a secret added by the PR", () => {
    const result = runOnMergeRef({
      prFiles: { "src/a.ts": SECRET_SOURCE },
      mainFiles: mainTouchesPolicy,
      event: "pull_request",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Possible hardcoded secret/);
  });

  it("still catches a protected path changed by the PR", () => {
    const result = runOnMergeRef({
      prFiles: { "eslint.config.js": "export default [{ x: 1 }];\n" },
      mainFiles: { "src/b.ts": "export const b = 1;\n" },
      event: "pull_request",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /Protected compliance path changed: eslint\.config\.js/,
    );
  });

  it("fails closed (exit 2) when HEAD is not a merge commit", () => {
    const result = runCiGate(
      { "src/a.ts": "export const a = 1;\n" },
      { "src/a.ts": "export const a = 2;\n" },
      { GITHUB_EVENT_NAME: "pull_request" },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/merge commit/);
  });
});

describe("compliance_gate --ci: Azure Pipelines pull requests", () => {
  function azurePrEnv() {
    const env = {
      ...process.env,
      BUILD_REASON: "PullRequest",
      SYSTEM_PULLREQUEST_TARGETBRANCH: "refs/heads/main",
    };
    delete env.COMPLIANCE_FRAMEWORK_OK;
    delete env.COMPLIANCE_BASE_REF;
    delete env.GITHUB_EVENT_NAME;
    return env;
  }

  /** PR merge ref; origin/main stays at the stale base, not the moved main tip. */
  function runAzureMerge({ prFiles, mainFiles }) {
    return withRepo((repo) => {
      repo.git("symbolic-ref", "HEAD", "refs/heads/main");
      repo.write("src/a.ts", "export const a = 1;\n");
      repo.write("eslint.config.js", "export default [];\n");
      const staleBase = repo.commit("base");
      repo.git("update-ref", "refs/remotes/origin/main", staleBase);
      repo.git("checkout", "-q", "-b", "pr");
      for (const [name, text] of Object.entries(prFiles)) repo.write(name, text);
      repo.commit("pr");
      repo.git("checkout", "-q", "main");
      for (const [name, text] of Object.entries(mainFiles)) repo.write(name, text);
      repo.commit("main moved after the PR was opened");
      repo.git("merge", "--no-ff", "-q", "-m", "merge", "pr");
      return runGate(repo, azurePrEnv());
    });
  }

  it("a leak on the PR is non-zero when BUILD_REASON=PullRequest", () => {
    const result = runAzureMerge({
      prFiles: { "src/a.ts": SECRET_SOURCE, "src/a.spec.ts": "export {};\n" },
      mainFiles: { "eslint.config.js": "export default [{}];\n" },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Possible hardcoded secret/);
  });

  it("a clean PR is exit 0 and does not blame later base-branch commits", () => {
    const result = runAzureMerge({
      prFiles: {
        "src/a.ts": "export const a = 2;\n",
        "src/a.spec.ts": "export {};\n",
      },
      mainFiles: { "eslint.config.js": "export default [{}];\n" },
    });
    expect(result.status).toBe(0);
  });

  it("fails closed when HEAD is not a merge commit", () => {
    const result = runCiGate(
      { "src/a.ts": "export const a = 1;\n" },
      { "src/a.ts": "export const a = 2;\n" },
      { BUILD_REASON: "PullRequest" },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/merge commit/);
  });
});

describe("waiver dates: leap days and zero fields", () => {
  const at = (iso, rest) =>
    parseWaiver(`x // ${MARK} ${rest}`, new Date(iso)).status;

  it("accepts a real leap day within 90 days", () => {
    expect(at("2028-02-20T12:00:00Z", "SEC-1 2028-02-29")).toBe("valid");
  });

  it("rejects Feb 29 in a non-leap year", () => {
    expect(at("2027-02-20T12:00:00Z", "SEC-1 2027-02-29")).toBe("malformed");
  });

  it.each(["SEC-1 2026-00-10", "SEC-1 2026-12-00", "SEC-1 2026-00-00"])(
    "rejects zero month/day: %s",
    (rest) => {
      expect(at("2026-11-16T12:00:00Z", rest)).toBe("malformed");
    },
  );
});
