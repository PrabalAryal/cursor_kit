/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */

const REPO = path.resolve(__dirname, "../..");
const RATCHET = path.join(REPO, ".cursor/hooks/scripts/coverage-ratchet.js");
const PREPUSH = path.join(REPO, ".compliance/githooks/pre-push");
const GATE = path.join(REPO, ".cursor/hooks/scripts/lib/compliance_gate.js");
const TIMEOUT = 120000;
const ZERO = "0".repeat(40);

let tmp;

function write(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

function git(args) {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: tmp, encoding: "utf8" },
  );
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

function commitAll(message) {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message]);
  return git(["rev-parse", "HEAD"]);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p1c2-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const metrics = (pct) => ({
  lines: pct,
  statements: pct,
  functions: pct,
  branches: pct,
});

describe("P1c-2 coverage ratchet", () => {
  const run = (...args) =>
    spawnSync(process.execPath, [RATCHET, ...args], {
      cwd: tmp,
      encoding: "utf8",
    });
  const summary = (pct) => {
    const entry = Object.fromEntries(
      Object.entries(metrics(pct)).map(([k, v]) => [k, { pct: v }]),
    );
    write(
      "coverage/coverage-summary.json",
      JSON.stringify({ total: entry, [path.join(tmp, "src/a.ts")]: entry }),
    );
  };
  const baseline = (pct) =>
    write(".compliance/coverage-baseline.json", JSON.stringify(metrics(pct)));
  const readBaseline = () =>
    JSON.parse(
      fs.readFileSync(path.join(tmp, ".compliance/coverage-baseline.json")),
    );

  beforeEach(() => write("src/a.ts", "export const a = 1;\n"));

  it("passes at or above the baseline and within 0.01 points", () => {
    baseline(80);
    summary(90);
    expect(run().status).toBe(0);
    summary(79.995);
    expect(run().status).toBe(0);
  });

  it("fails below the baseline and names the metric", () => {
    baseline(80);
    summary(79.5);
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/lines 79\.5% < baseline 80%/);
  });

  it("--update raises the baseline", () => {
    baseline(80);
    summary(90);
    expect(run("--update").status).toBe(0);
    expect(readBaseline()).toEqual(metrics(90));
  });

  it("--update refuses to lower the baseline", () => {
    baseline(80);
    summary(70);
    const r = run("--update");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/refusing to lower/);
    expect(readBaseline()).toEqual(metrics(80));
  });

  it("--update keeps the old value inside the tolerance", () => {
    baseline(80);
    summary(79.995);
    expect(run("--update").status).toBe(0);
    expect(readBaseline()).toEqual(metrics(80));
  });

  it("is visibly not applicable when there are no src files", () => {
    fs.rmSync(path.join(tmp, "src"), { recursive: true });
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/ratchet not applicable: no src files/);
  });

  it("fails when src exists but there is no baseline", () => {
    summary(90);
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/run --update to create the baseline/);
  });

  it("fails when src exists but no coverage summary was produced", () => {
    baseline(80);
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/coverage-summary\.json is missing/);
  });

  it("--update creates the baseline when none exists", () => {
    summary(90);
    expect(run("--update").status).toBe(0);
    expect(readBaseline()).toEqual(metrics(90));
  });
});

describe(".compliance/coverage-baseline.json is protected in CI", () => {
  it("compliance_gate --ci exits 1 when the baseline changes", () => {
    git(["init", "-q", "-b", "main"]);
    write("README.md", "base\n");
    write(".compliance/coverage-baseline.json", JSON.stringify(metrics(80)));
    commitAll("base");
    git(["checkout", "-q", "-b", "feature"]);
    write(".compliance/coverage-baseline.json", JSON.stringify(metrics(10)));
    commitAll("lower the baseline");
    const env = { ...process.env, COMPLIANCE_BASE_REF: "main" };
    delete env.GITHUB_EVENT_NAME;
    const r = spawnSync(process.execPath, [GATE, "--ci"], {
      cwd: tmp,
      env,
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
  });
});

describe("P1c-2 real coverage run", () => {
  it(
    "vitest --coverage writes a summary the ratchet accepts",
    () => {
      linkVitest();
      write("src/a.service.ts", "export const a = 1;\n");
      write("src/app.module.ts", "export const m = 1;\n");
      write(
        "src/a.service.spec.ts",
        'import { a } from "./a.service";\nit("a", () => { expect(a).toBe(1); });\n',
      );
      const cov = spawnSync(
        process.execPath,
        [
          path.join(REPO, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          ".compliance/vitest.config.js",
          "--project",
          "project",
          "--coverage",
        ],
        { cwd: tmp, encoding: "utf8" },
      );
      expect(cov.status).toBe(0);
      const files = Object.keys(
        JSON.parse(
          fs.readFileSync(path.join(tmp, "coverage/coverage-summary.json")),
        ),
      ).filter((k) => k !== "total");
      expect(files.map((f) => path.basename(f))).toEqual(["a.service.ts"]);
      const update = spawnSync(process.execPath, [RATCHET, "--update"], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(update.status).toBe(0);
      const check = spawnSync(process.execPath, [RATCHET], {
        cwd: tmp,
        encoding: "utf8",
      });
      expect(check.status).toBe(0);
    },
    TIMEOUT,
  );
});

function copyLib() {
  fs.cpSync(
    path.join(REPO, ".cursor/hooks/scripts/lib"),
    path.join(tmp, ".cursor/hooks/scripts/lib"),
    { recursive: true },
  );
}

function linkVitest() {
  fs.symlinkSync(
    path.join(REPO, "node_modules"),
    path.join(tmp, "node_modules"),
    "dir",
  );
  fs.mkdirSync(path.join(tmp, ".compliance"), { recursive: true });
  fs.copyFileSync(
    path.join(REPO, ".compliance/vitest.config.js"),
    path.join(tmp, ".compliance/vitest.config.js"),
  );
  copyLib();
}

describe("P1c-2 pre-push hook", () => {
  const passing = (name) =>
    `import { v } from "./${name}";\nit("ok", () => { expect(v).toBe(1); });\n`;
  const failing = (name) =>
    `import { v } from "./${name}";\nit("bad", () => { expect(v).toBe(2); });\n`;

  /** Base commit, then `files` as the pushed commit; returns the hook result. */
  function push(files, { link = true, remoteSha, env = {} } = {}) {
    git(["init", "-q", "-b", "main"]);
    if (link) linkVitest();
    else copyLib();
    write("README.md", "base\n");
    write(".gitignore", "node_modules\n");
    const base = commitAll("base");
    for (const [rel, text] of Object.entries(files)) write(rel, text);
    const head = commitAll("pushed");
    const stdin = `refs/heads/main ${head} refs/heads/main ${remoteSha || base}\n`;
    return spawnSync(process.execPath, [PREPUSH], {
      cwd: tmp,
      env: { ...process.env, ...env },
      input: stdin,
      encoding: "utf8",
      timeout: TIMEOUT,
    });
  }
  const src = "export const v = 1;\n";

  it(
    "passes a clean push with a passing spec",
    () => {
      const r = push({
        "src/a.service.ts": src,
        "src/a.service.spec.ts": passing("a.service"),
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "blocks when a related test fails",
    () => {
      const r = push({
        "src/a.service.ts": src,
        "src/a.service.spec.ts": failing("a.service"),
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/pre-push blocked: tests failed/);
    },
    TIMEOUT,
  );

  it(
    "blocks a changed test file that fails even with no source change",
    () => {
      const r = push({
        "tests/x.test.js": "it('bad', () => { expect(1).toBe(2); });\n",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/tests failed/);
    },
    TIMEOUT,
  );

  it(
    "runs a changed kit self-test under the kit project and blocks when it fails",
    () => {
      const pass = push({
        ".compliance/tests/x.test.js":
          "it('ok', () => { expect(1).toBe(1); });\n",
      });
      expect(pass.stderr).toBe("");
      expect(pass.status).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "blocks a failing changed kit self-test",
    () => {
      const r = push({
        ".compliance/tests/x.test.js":
          "it('bad', () => { expect(1).toBe(2); });\n",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/tests failed/);
    },
    TIMEOUT,
  );

  it(
    "blocks an in-scope source with no related test, naming it",
    () => {
      const r = push({ "src/a.service.ts": src });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/no tests cover: src\/a\.service\.ts/);
    },
    TIMEOUT,
  );

  it(
    "ignores out-of-scope files",
    () => {
      const r = push({ "src/app.module.ts": src, "docs/x.md": "x\n" });
      expect(r.status).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "blocks when Vitest cannot start",
    () => {
      const r = push({ "src/a.service.ts": src }, { link: false });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Vitest cannot start/);
    },
    TIMEOUT,
  );

  it(
    "blocks on timeout",
    () => {
      const r = push(
        {
          "src/a.service.ts": src,
          "src/a.service.spec.ts": passing("a.service"),
        },
        { env: { COMPLIANCE_PREPUSH_TIMEOUT_MS: "1" } },
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/timed out/);
    },
    TIMEOUT,
  );

  it(
    "blocks when the pushed range cannot be resolved",
    () => {
      const r = push(
        { "src/a.service.ts": src },
        { remoteSha: "1".repeat(40) },
      );
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/cannot resolve the pushed range/);
    },
    TIMEOUT,
  );

  it(
    "handles a first push to a remote with no history (zero remote sha)",
    () => {
      const r = push(
        {
          "src/a.service.ts": src,
          "src/a.service.spec.ts": passing("a.service"),
        },
        { remoteSha: ZERO },
      );
      expect(r.status).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "uses one batch run above 10 files and still names uncovered files",
    () => {
      const files = {};
      for (let i = 0; i < 11; i += 1) files[`src/f${i}.service.ts`] = src;
      const r = push(files);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(
        /no tests cover: .*f0\.service\.ts.*f10\.service\.ts/,
      );
    },
    TIMEOUT,
  );
});
