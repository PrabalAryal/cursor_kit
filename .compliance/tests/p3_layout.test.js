/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */
const {
  isProtectedFrameworkPath,
} = require("../../.cursor/hooks/scripts/lib/framework_paths");
const { loadProfile } = require("../../.cursor/eslint/profiles");

const REPO = path.resolve(__dirname, "../..");
const KIT = path.join(REPO, ".compliance");
const TIMEOUT = 180000;

let tmp;

function write(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

const read = (rel) => fs.readFileSync(path.join(tmp, rel), "utf8");
const readPkg = () => JSON.parse(read("package.json"));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p31-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("P3-1 profile location", () => {
  it("prefers .compliance/ and falls back to a legacy root file", () => {
    expect(loadProfile(tmp).name).toBe("generic");
    write("compliance.profile.json", '{"profile":"express"}');
    expect(loadProfile(tmp).name).toBe("express");
    write(".compliance/compliance.profile.json", '{"profile":"angular"}');
    expect(loadProfile(tmp).name).toBe("angular");
  });
});

describe("P3-1 protection of the kit folder", () => {
  it("protects /.compliance/ as a whole at the repo root only", () => {
    for (const rel of [
      ".compliance/setup.js",
      ".compliance/tests/x.test.js",
      ".compliance/githooks/pre-push",
      ".compliance/docs/review-findings.md",
    ]) {
      expect(isProtectedFrameworkPath(path.join(tmp, rel), tmp)).toBe(true);
    }
    expect(
      isProtectedFrameworkPath(path.join(tmp, "src/.compliance/x.js"), tmp),
    ).toBe(false);
    expect(
      isProtectedFrameworkPath(path.join(tmp, ".compliance/tools/bin/x"), tmp),
    ).toBe(false);
  });
});

describe("P3-1 compliance:selftest", () => {
  it("prints NOT APPLICABLE and exits 0 when .compliance/tests is absent", () => {
    const r = spawnSync(
      process.execPath,
      [path.join(KIT, "tools/selftest.js")],
      { cwd: tmp, encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/NOT APPLICABLE: no kit tests/);
  });
});

describe("P3-1 setup migrates an existing install", () => {
  const git = (...args) =>
    spawnSync("git", args, { cwd: tmp, encoding: "utf8" });
  const setup = (...args) =>
    spawnSync(
      process.execPath,
      [".compliance/setup.js", "--no-install", ...args],
      { cwd: tmp, encoding: "utf8" },
    );

  beforeEach(() => {
    fs.mkdirSync(path.join(tmp, ".compliance/tools"), { recursive: true });
    fs.copyFileSync(
      path.join(KIT, "setup.js"),
      path.join(tmp, ".compliance/setup.js"),
    );
    fs.cpSync(
      path.join(KIT, "githooks"),
      path.join(tmp, ".compliance/githooks"),
      { recursive: true },
    );
    git("init", "-q", "-b", "main");
  });

  it("rewrites only exact old kit defaults and keeps the project's own files", () => {
    write(
      "package.json",
      JSON.stringify({
        name: "app",
        scripts: {
          "compliance:secrets":
            "node tools/run.js gitleaks detect --no-git --no-banner --redact --exit-code 1 --source . --config .gitleaks.toml",
          "compliance:lint": "eslint src --max-warnings=0",
          "compliance:setup": "node compliance_setup.js",
          test: "vitest run",
          format: "prettier --write .",
        },
      }),
    );
    write("compliance.profile.json", '{"profile":"express"}\n');
    write("coverage-baseline.json", '{"lines":80}\n');
    write("eslint.config.js", "// the project's own root file\n");
    write(".gitignore", "node_modules/\ndist/\n");

    const first = setup("--adopt");
    expect(first.status).toBe(0);
    const scripts = readPkg().scripts;
    expect(scripts["compliance:secrets"]).toMatch(
      /^node \.compliance\/tools\/run\.js .*--config \.compliance\/\.gitleaks\.toml$/,
    );
    expect(scripts["compliance:setup"]).toBe("node .compliance/setup.js");
    // Edited or generic project scripts are never touched.
    expect(scripts["compliance:lint"]).toBe("eslint src --max-warnings=0");
    expect(scripts.test).toBe("vitest run");
    expect(scripts.format).toBe("prettier --write .");
    // Legacy root files are copied, never moved or overwritten.
    expect(read(".compliance/compliance.profile.json")).toBe(
      '{"profile":"express"}\n',
    );
    expect(read("compliance.profile.json")).toBe('{"profile":"express"}\n');
    expect(read(".compliance/coverage-baseline.json")).toBe('{"lines":80}\n');
    expect(read("eslint.config.js")).toBe("// the project's own root file\n");
    expect(first.stdout).toMatch(/left untouched.*compliance\.profile\.json/s);

    const gitignore = read(".gitignore");
    expect(gitignore.startsWith("node_modules/\ndist/\n")).toBe(true);
    expect(gitignore).toMatch(/\.compliance\/tools\/bin\/\*/);
    expect(git("config", "--get", "core.hooksPath").stdout.trim()).toBe(
      ".compliance/githooks",
    );

    const snapshot = ["package.json", ".gitignore"].map(read);
    const second = setup("--adopt");
    expect(second.status).toBe(0);
    expect(["package.json", ".gitignore"].map(read)).toEqual(snapshot);
    expect(read(".gitignore").match(/compliance-kit \(managed/g)).toHaveLength(
      1,
    );
  });

  it("default mode leaves old kit scripts alone and reports the adopted layout", () => {
    const text = JSON.stringify({
      name: "app",
      scripts: {
        "compliance:secrets":
          "node tools/run.js gitleaks detect --no-git --no-banner --redact --exit-code 1 --source . --config .gitleaks.toml",
        "compliance:setup": "node compliance_setup.js",
      },
    });
    write("package.json", text);
    const r = setup();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/adopted layout detected/);
    expect(read("package.json")).toBe(text);
  });

  it("switches the old .githooks path but never a project's own hooks path", () => {
    git("config", "core.hooksPath", ".githooks");
    expect(setup().status).toBe(0);
    expect(git("config", "--get", "core.hooksPath").stdout.trim()).toBe(
      ".compliance/githooks",
    );

    git("config", "core.hooksPath", "tools/my-hooks");
    const r = setup();
    expect(r.status).toBe(0);
    expect(git("config", "--get", "core.hooksPath").stdout.trim()).toBe(
      "tools/my-hooks",
    );
    expect(r.stdout).toMatch(/left unchanged/);
  });
});

describe("P3-1 acceptance: a fresh project outside the repo", () => {
  const COPY_SKIP = [
    `${path.sep}tests`,
    `${path.sep}docs`,
    `${path.sep}bin`,
    `${path.sep}state`,
  ];

  const sh = (command, args, env = {}) =>
    spawnSync(command, args, {
      cwd: tmp,
      encoding: "utf8",
      env: { ...process.env, npm_config_update_notifier: "false", ...env },
    });

  function makeProject(profile) {
    const angular = profile === "angular";
    write(
      "package.json",
      JSON.stringify(
        {
          name: "fresh-app",
          version: "1.0.0",
          private: true,
          dependencies: angular
            ? { "@angular/core": "^22.0.0" }
            : { express: "^5.0.0" },
        },
        null,
        2,
      ),
    );
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "commonjs",
          types: [],
          noEmit: true,
        },
        include: ["src"],
        exclude: ["src/**/*.test.ts"],
      }),
    );
    if (angular) {
      write(
        "tsconfig.app.json",
        JSON.stringify({ extends: "./tsconfig.json" }),
      );
    }
    write("src/app/core/value.ts", "export const value: number = 1;\n");
    write(
      "src/app/core/value.test.ts",
      'import { value } from "./value";\n\nit("value is 1", () => {\n  expect(value).toBe(1);\n});\n',
    );
    // Only the three kit folders are copied in (no tests, docs or binaries).
    for (const dir of [".compliance", ".cursor", ".github"]) {
      fs.cpSync(path.join(REPO, dir), path.join(tmp, dir), {
        recursive: true,
        filter: (source) =>
          !COPY_SKIP.some((skip) => path.relative(REPO, source).endsWith(skip)),
      });
    }
    fs.rmSync(path.join(tmp, ".compliance/compliance.profile.json"), {
      force: true,
    });
    fs.rmSync(path.join(tmp, ".compliance/coverage-baseline.json"), {
      force: true,
    });
    fs.symlinkSync(
      path.join(REPO, "node_modules"),
      path.join(tmp, "node_modules"),
      "dir",
    );
  }

  it.each([
    ["express", "boundaries/dependencies", false],
    ["angular", "boundaries/dependencies", true],
  ])(
    "%s: setup twice, then lint, test and typecheck run from the root",
    (profile, boundariesRule, hasAngularRules) => {
      makeProject(profile);

      const first = sh(process.execPath, [
        ".compliance/setup.js",
        "--no-install",
        "--adopt",
      ]);
      expect(first.status).toBe(0);
      expect(JSON.parse(read(".compliance/compliance.profile.json"))).toEqual({
        profile,
      });
      const afterFirst = ["package.json", ".gitignore"].map(read);
      const second = sh(process.execPath, [
        ".compliance/setup.js",
        "--no-install",
        "--adopt",
      ]);
      expect(second.status).toBe(0);
      expect(["package.json", ".gitignore"].map(read)).toEqual(afterFirst);

      for (const script of [
        ["compliance:lint", "--", "--max-warnings=0"],
        ["compliance:test"],
        ["compliance:typecheck"],
      ]) {
        const r = sh("npm", ["run", ...script]);
        expect(r.status).toBe(0);
      }
      expect(sh("npm", ["run", "compliance:selftest"]).stdout).toMatch(
        /NOT APPLICABLE: no kit tests/,
      );

      const printed = sh(process.execPath, [
        "node_modules/eslint/bin/eslint.js",
        "-c",
        ".compliance/eslint.config.js",
        "--print-config",
        "src/app/core/value.ts",
      ]);
      expect(printed.status).toBe(0);
      const rules = Object.keys(JSON.parse(printed.stdout).rules);
      expect(rules).toContain(boundariesRule);
      expect(rules.some((id) => id.startsWith("@angular-eslint/"))).toBe(
        hasAngularRules,
      );
    },
    TIMEOUT,
  );

  it.each(["express", "angular"])(
    "%s: default setup leaves package.json alone and run.js lint, test, typecheck pass",
    (profile) => {
      makeProject(profile);
      const before = read("package.json");

      const first = sh(process.execPath, [
        ".compliance/setup.js",
        "--no-install",
      ]);
      expect(first.status).toBe(0);
      expect(read("package.json")).toBe(before);
      const afterFirst = [".gitignore", ".compliance/package.json"].map(read);
      expect(
        sh(process.execPath, [".compliance/setup.js", "--no-install"]).status,
      ).toBe(0);
      expect([".gitignore", ".compliance/package.json"].map(read)).toEqual(
        afterFirst,
      );

      const entry = (...args) =>
        sh(process.execPath, [".compliance/tools/run.js", ...args]);
      expect(entry("lint", "--max-warnings=0").status).toBe(0);
      expect(entry("test").status).toBe(0);
      expect(entry("typecheck").status).toBe(0);
      expect(entry("selftest").stdout).toMatch(/NOT APPLICABLE: no kit tests/);
      expect(read("package.json")).toBe(before);
    },
    TIMEOUT,
  );
});
