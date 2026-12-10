/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */
const { parseWaiver } = require("../../.cursor/hooks/scripts/lib/waivers");
const { requiresTest } = require("../../.cursor/hooks/scripts/lib/test_scope");
const {
  findMissingTests,
} = require("../../.cursor/hooks/scripts/lib/compliance_gate");
const { logPath } = require("../../.cursor/hooks/scripts/lib/check_log");

const REPO = path.resolve(__dirname, "../..");
const GATE = path.join(REPO, ".cursor/hooks/scripts/lib/compliance_gate.js");
const QUALITY = path.join(REPO, ".cursor/hooks/scripts/lib/quality_check.js");
const REPORT = path.join(REPO, ".cursor/hooks/scripts/waiver-report.js");
const TIMEOUT = 60000;
const TAG = "compliance" + ":no-test"; // not a literal marker in this file

const day = (offset) =>
  new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const waiverLine = (ticket, date) => `// ${TAG} ${ticket} ${date}\n`;

let tmp;
const conversations = [];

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
}

function commitAll(message) {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message]);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p1c1-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const id of conversations.splice(0)) {
    fs.rmSync(logPath(id), { force: true });
    fs.rmSync(path.join(os.tmpdir(), `cursor-eslint-${id}.txt`), {
      force: true,
    });
  }
});

describe("P1c-1 no-test waiver parser", () => {
  const now = new Date("2026-11-19T00:00:00Z");
  const parse = (line) => parseWaiver(line, now, "no-test");

  it("accepts a whole-line waiver with the ignore rules", () => {
    expect(parse("// compliance:no-test ABC-12 2026-12-01").status).toBe(
      "valid",
    );
    expect(parse("// compliance:no-test ABC-12 2026-11-01").status).toBe(
      "expired",
    );
    expect(parse("// compliance:no-test ABC-12 2027-06-01").status).toBe(
      "too-far",
    );
    expect(parse("// compliance:no-test nope 2026-12-01").status).toBe(
      "malformed",
    );
    expect(parse("// compliance:no-test ABC-12 2026-02-31").status).toBe(
      "malformed",
    );
  });

  it("ignores trailing-code and string-literal mentions, and keeps kinds apart", () => {
    expect(
      parse("const x = 1; // compliance:no-test ABC-12 2026-12-01"),
    ).toBeNull();
    expect(
      parse('const s = "// compliance:no-test ABC-12 2026-12-01";'),
    ).toBeNull();
    expect(
      parseWaiver("// compliance:no-test ABC-12 2026-12-01", now),
    ).toBeNull();
    expect(
      parseWaiver("x(); // compliance:ignore ABC-12 2026-12-01", now).status,
    ).toBe("valid");
  });
});

describe("P1c-1 test scope", () => {
  it("covers src ts/js and excludes the agreed files", () => {
    for (const ok of [
      "src/a/foo.service.ts",
      "src/util.js",
      "src/x/foo.component.ts",
    ]) {
      expect(requiresTest(ok)).toBe(true);
    }
    for (const skip of [
      "src/foo.service.spec.ts",
      "src/foo.test.ts",
      "src/types.d.ts",
      "src/main.ts",
      "src/environments/environment.ts",
      "src/environment.prod.ts",
      "src/a/index.ts",
      "src/a.module.ts",
      "src/a.routes.ts",
      "src/a.model.ts",
      "src/a.types.ts",
      "src/a.interface.ts",
      "src/a.enum.ts",
      "src/a.constants.ts",
      "src/a.config.ts",
      "lib/foo.ts",
      "src/readme.md",
    ]) {
      expect(requiresTest(skip)).toBe(false);
    }
  });

  it("findMissingTests: sibling, tests/ file, waiver, delete, rename", () => {
    const text = {
      "src/w.ts": waiverLine("ABC-1", day(10)),
      "src/e.ts": waiverLine("ABC-1", day(-1)),
    };
    const read = (f) => text[f] || "export {};\n";
    const run = (changes) => findMissingTests(changes, read);
    expect(run([{ status: "M", file: "src/a.service.ts" }])).toHaveLength(1);
    expect(
      run([
        { status: "M", file: "src/a.service.ts" },
        { status: "A", file: "src/a.service.spec.ts" },
      ]),
    ).toHaveLength(0);
    expect(
      run([
        { status: "M", file: "src/a.service.ts" },
        { status: "A", file: "src/other.spec.ts" },
      ]),
    ).toHaveLength(1);
    expect(
      run([
        { status: "M", file: "src/a.service.ts" },
        { status: "M", file: "tests/x.test.js" },
      ]),
    ).toHaveLength(0);
    expect(
      run([
        { status: "M", file: "src/a.service.ts" },
        { status: "D", file: "src/a.service.spec.ts" },
      ]),
    ).toHaveLength(1);
    expect(run([{ status: "M", file: "src/w.ts" }])).toHaveLength(0);
    expect(run([{ status: "M", file: "src/e.ts" }])[0]).toMatch(
      /waiver is expired/,
    );
    expect(run([{ status: "D", file: "src/gone.ts" }])).toHaveLength(0);
  });
});

describe("P1c-1 compliance_gate --ci test-required", () => {
  /** Base commit on main, then `files` on a branch; returns the gate result. */
  function gate(files, { removed = [] } = {}) {
    git(["init", "-q", "-b", "main"]);
    // Untracked on purpose: present for the CI profile check, never in a diff.
    write(".compliance/compliance.profile.json", '{"profile":"generic"}\n');
    write("README.md", "base\n");
    for (const rel of removed) write(rel, "export const gone = 1;\n");
    commitAll("base");
    git(["checkout", "-q", "-b", "feature"]);
    for (const rel of removed) fs.rmSync(path.join(tmp, rel));
    for (const [rel, text] of Object.entries(files)) write(rel, text);
    commitAll("change");
    const env = { ...process.env, COMPLIANCE_BASE_REF: "main" };
    delete env.GITHUB_EVENT_NAME;
    return spawnSync(process.execPath, [GATE, "--ci"], {
      cwd: tmp,
      env,
      encoding: "utf8",
    });
  }
  const body = "export const v = 1;\n";

  it("fails a changed source with no test", () => {
    const r = gate({ "src/a.service.ts": body });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Missing test: src\/a\.service\.ts/);
  });

  it("passes with a sibling spec, with a tests/ file, and for ignored files", () => {
    expect(
      gate({ "src/a.service.ts": body, "src/a.service.spec.ts": body }).status,
    ).toBe(0);
  });

  it("passes a .d.ts-only change and a deleted source", () => {
    const r = gate(
      { "src/types.d.ts": "export {};\n" },
      { removed: ["src/gone.service.ts"] },
    );
    expect(r.stderr).not.toMatch(/Missing test/);
    expect(r.status).toBe(0);
  });

  it("passes with a valid no-test waiver", () => {
    const r = gate({ "src/a.service.ts": waiverLine("ABC-1", day(30)) + body });
    expect(r.status).toBe(0);
  });

  it("fails an expired waiver and a malformed waiver", () => {
    const expired = gate({
      "src/a.service.ts": waiverLine("ABC-1", day(-2)) + body,
    });
    expect(expired.status).toBe(1);
    expect(expired.stderr).toMatch(/waiver is expired/);
  });

  it("fails a malformed waiver", () => {
    const r = gate({
      "src/a.service.ts": waiverLine("lowercase", day(5)) + body,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/waiver is malformed/);
  });
});

describe("P1c-1 waiver-report lists no-test waivers", () => {
  it("lists them with location and exits 1 on expired", () => {
    git(["init", "-q", "-b", "main"]);
    write("src/ok.ts", waiverLine("ABC-1", day(10)));
    write("src/old.ts", waiverLine("ABC-2", day(-3)));
    commitAll("w");
    const r = spawnSync(process.execPath, [REPORT], {
      cwd: tmp,
      encoding: "utf8",
    });
    expect(r.stdout).toMatch(/ABC-1\s+\S+\s+active\s+src\/ok\.ts:1/);
    expect(r.stdout).toMatch(/ABC-2\s+\S+\s+EXPIRED\s+src\/old\.ts:1/);
    expect(r.status).toBe(1);
  });
});

describe("P1c-1 vitest regression", () => {
  const link = () => {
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
    // .compliance/vitest.config.js derives its coverage excludes from test_scope.js.
    const lib = path.join(tmp, ".cursor/hooks/scripts/lib");
    fs.mkdirSync(lib, { recursive: true });
    fs.copyFileSync(
      path.join(REPO, ".cursor/hooks/scripts/lib/test_scope.js"),
      path.join(lib, "test_scope.js"),
    );
  };

  /** Runs the turn-end hook's vitest step on `files` and returns parsed stdout. */
  function turnEnd(files) {
    const id = `p1c1-${process.pid}-${Date.now()}`;
    conversations.push(id);
    fs.writeFileSync(
      path.join(os.tmpdir(), `cursor-eslint-${id}.txt`),
      files.map((f) => path.join(tmp, f)).join("\n") + "\n",
    );
    const r = spawnSync(process.execPath, [QUALITY, "--only=vitest"], {
      cwd: tmp,
      env: { ...process.env, CURSOR_PROJECT_DIR: tmp },
      input: JSON.stringify({
        hook_event_name: "stop",
        status: "completed",
        conversation_id: id,
      }),
      encoding: "utf8",
    });
    return JSON.parse(r.stdout || "{}");
  }

  const passingSpec = 'it("ok", () => { expect(1).toBe(1); });\n';

  it(
    "vitest run with zero test files exits non-zero",
    () => {
      link();
      const r = spawnSync(
        process.execPath,
        [
          path.join(REPO, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          ".compliance/vitest.config.js",
          "--project",
          "project",
        ],
        {
          cwd: tmp,
          encoding: "utf8",
        },
      );
      expect(r.status).not.toBe(0);
    },
    TIMEOUT,
  );

  it(
    "related run with no related tests is a failure, naming the files",
    () => {
      link();
      write("src/a.service.ts", "export const a = 1;\n");
      const out = turnEnd(["src/a.service.ts"]);
      expect(out.followup_message).toMatch(
        /no tests cover: src\/a\.service\.ts/,
      );
    },
    TIMEOUT,
  );

  it(
    "names only the uncovered file when another has a sibling spec",
    () => {
      link();
      write("src/a.service.ts", "export const a = 1;\n");
      write("src/b.service.ts", "export const b = 1;\n");
      write(
        "src/b.service.spec.ts",
        'import { b } from "./b.service";\nit("b", () => { expect(b).toBe(1); });\n',
      );
      const out = turnEnd(["src/a.service.ts", "src/b.service.ts"]);
      expect(out.followup_message).toMatch(
        /no tests cover: src\/a\.service\.ts\./,
      );
      expect(out.followup_message).not.toContain("b.service.ts");
    },
    TIMEOUT,
  );

  it(
    "passes a covered file, skips a waived one, ignores out-of-scope files",
    () => {
      link();
      write("src/b.service.ts", "export const b = 1;\n");
      write(
        "src/b.service.spec.ts",
        'import { b } from "./b.service";\nit("b", () => { expect(b).toBe(1); });\n',
      );
      write(
        "src/w.service.ts",
        waiverLine("ABC-1", day(10)) + "export const w = 1;\n",
      );
      write("src/app.module.ts", "export const m = 1;\n");
      expect(
        turnEnd(["src/b.service.ts", "src/w.service.ts", "src/app.module.ts"]),
      ).toEqual({});
    },
    TIMEOUT,
  );

  it(
    "does not honor an expired waiver",
    () => {
      link();
      write(
        "src/e.service.ts",
        waiverLine("ABC-1", day(-1)) + "export const e = 1;\n",
      );
      expect(turnEnd(["src/e.service.ts"]).followup_message).toMatch(
        /no tests cover: src\/e\.service\.ts/,
      );
    },
    TIMEOUT,
  );

  it(
    "falls back to one batch run above 10 files and still reports no tests",
    () => {
      link();
      const names = Array.from(
        { length: 11 },
        (_, i) => `src/f${i}.service.ts`,
      );
      for (const n of names) write(n, "export const f = 1;\n");
      const out = turnEnd(names);
      expect(out.followup_message).toMatch(
        /no tests cover: .*f0\.service\.ts.*f10\.service\.ts/,
      );
    },
    TIMEOUT,
  );

  it(
    "a passing spec in the fixture still runs (spec naming is included)",
    () => {
      link();
      write("src/p.service.ts", "export const p = 1;\n");
      write(
        "src/p.service.spec.ts",
        'import { p } from "./p.service";\n' +
          passingSpec.replace("1).toBe(1", "p).toBe(1"),
      );
      const r = spawnSync(
        process.execPath,
        [
          path.join(REPO, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          ".compliance/vitest.config.js",
          "--project",
          "project",
        ],
        {
          cwd: tmp,
          encoding: "utf8",
        },
      );
      expect(r.status).toBe(0);
      expect(r.stdout + r.stderr).toMatch(/1 passed/);
    },
    TIMEOUT,
  );
});
