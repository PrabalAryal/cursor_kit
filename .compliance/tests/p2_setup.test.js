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
const {
  isAllowlisted,
} = require("../../.cursor/hooks/scripts/lib/confirm_shell");

const REPO = path.resolve(__dirname, "../..");
const KIT = path.join(REPO, ".compliance");
const TOOLS = ["compliance_typecheck.js", "compliance_build.js"];

let tmp;

function write(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

const pkgText = (pkg, indent = 2) => `${JSON.stringify(pkg, null, indent)}\n`;
const readPkg = () =>
  JSON.parse(fs.readFileSync(path.join(tmp, "package.json")));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p2s-"));
  fs.mkdirSync(path.join(tmp, ".compliance", "tools"), { recursive: true });
  fs.copyFileSync(
    path.join(KIT, "setup.js"),
    path.join(tmp, ".compliance", "setup.js"),
  );
  for (const tool of TOOLS) {
    fs.copyFileSync(
      path.join(KIT, "tools", tool),
      path.join(tmp, ".compliance", "tools", tool),
    );
  }
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const setup = (...args) =>
  spawnSync(
    process.execPath,
    [".compliance/setup.js", "--no-install", ...args],
    { cwd: tmp, encoding: "utf8" },
  );
const adopt = () => setup("--adopt");

describe("default mode .compliance/setup.js --no-install", () => {
  it("creates no package.json and installs the kit dependencies at kit level", () => {
    const r = setup();
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(tmp, "package.json"))).toBe(false);
    expect(fs.existsSync(path.join(tmp, "node_modules"))).toBe(false);
    const kitPkg = JSON.parse(
      fs.readFileSync(path.join(tmp, ".compliance/package.json"), "utf8"),
    );
    expect(kitPkg.devDependencies.vitest).toBe("4.1.12");
    expect(kitPkg.devDependencies["@vitest/coverage-v8"]).toBe("4.1.12");
    expect(kitPkg.devDependencies).toHaveProperty("eslint");
    expect(kitPkg.devDependencies).toHaveProperty("typescript");
  });

  it("leaves an existing package.json byte-identical, even for Angular", () => {
    const text = pkgText(
      {
        name: "app",
        scripts: { test: "ng test" },
        dependencies: { "@angular/core": "^19.0.0" },
        devDependencies: { vitest: "^3.0.0" },
      },
      4,
    );
    write("package.json", text);
    const r = setup();
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/adopted layout detected/);
    expect(fs.readFileSync(path.join(tmp, "package.json"), "utf8")).toBe(text);
    expect(fs.existsSync(path.join(tmp, "node_modules"))).toBe(false);
  });

  it("reports an adopted layout and leaves its keys alone", () => {
    const text = pkgText({
      name: "app",
      scripts: { "compliance:lint": "eslint src" },
      devDependencies: { eslint: "^9.0.0" },
    });
    write("package.json", text);
    const r = setup();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/adopted layout detected/);
    expect(fs.readFileSync(path.join(tmp, "package.json"), "utf8")).toBe(text);
  });
});

describe("P2-2 .compliance/setup.js --adopt --no-install", () => {
  it("creates a private package.json named after the folder when missing", () => {
    const r = adopt();
    expect(r.status).toBe(0);
    const pkg = readPkg();
    expect(pkg.private).toBe(true);
    expect(pkg.name).toBe(path.basename(tmp).toLowerCase());
    expect(pkg.scripts["compliance:lint"]).toBeDefined();
    expect(pkg.devDependencies.vitest).toBe("4.1.12");
    expect(pkg.devDependencies["@vitest/coverage-v8"]).toBe("4.1.12");
    expect(pkg.devDependencies["@angular/cli"]).toBeUndefined();
    expect(pkg.scripts.build).toBeUndefined();
  });

  it("overwrites nothing in an existing Angular project", () => {
    const original = {
      name: "app",
      version: "2.0.0",
      scripts: { test: "ng test", lint: "ng lint", build: "ng build --prod" },
      dependencies: { "@angular/core": "^19.0.0" },
      devDependencies: {
        "@angular/cli": "^19.1.0",
        typescript: "~5.6.0",
        vitest: "3.2.4",
        eslint: "^8.0.0",
      },
    };
    write("package.json", pkgText(original, 4));
    const r = adopt();
    expect(r.status).toBe(0);
    const pkg = readPkg();
    expect(pkg.scripts.test).toBe("ng test");
    expect(pkg.scripts.lint).toBe("ng lint");
    expect(pkg.scripts.build).toBe("ng build --prod");
    expect(pkg.devDependencies["@angular/cli"]).toBe("^19.1.0");
    expect(pkg.devDependencies.typescript).toBe("~5.6.0");
    expect(pkg.devDependencies.eslint).toBe("^8.0.0");
    expect(pkg.devDependencies.vitest).toBe("3.2.4");
    expect(pkg.devDependencies["@vitest/coverage-v8"]).toBe("3.2.4");
    expect(pkg.devDependencies["@angular/build"]).toBe("^22.2.0");
    // Key order preserved; new keys appended after the existing ones.
    expect(Object.keys(pkg.scripts).slice(0, 3)).toEqual([
      "test",
      "lint",
      "build",
    ]);
    expect(Object.keys(pkg.devDependencies).slice(0, 4)).toEqual([
      "@angular/cli",
      "typescript",
      "vitest",
      "eslint",
    ]);
    expect(Object.keys(pkg)).toEqual(Object.keys(original));
    expect(fs.readFileSync(path.join(tmp, "package.json"), "utf8")).toMatch(
      /\n {2}"name"/,
    );
  });

  it("skips Angular packages for a non-Angular project and says so", () => {
    write("package.json", pkgText({ name: "api", scripts: { build: "tsc" } }));
    const r = adopt();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/@angular\/core is not declared/);
    const pkg = readPkg();
    expect(pkg.devDependencies["@angular/build"]).toBeUndefined();
    expect(
      pkg.devDependencies["@angular-eslint/eslint-plugin"],
    ).toBeUndefined();
    expect(pkg.devDependencies.typescript).toBeUndefined();
    expect(pkg.scripts.build).toBe("tsc");
    expect(pkg.scripts.start).toBeUndefined();
  });

  it("is idempotent: a second run leaves package.json byte-identical", () => {
    write("package.json", pkgText({ name: "api" }));
    adopt();
    const first = fs.readFileSync(path.join(tmp, "package.json"));
    const r = adopt();
    expect(r.stdout).toMatch(/not rewritten/);
    expect(fs.readFileSync(path.join(tmp, "package.json")).equals(first)).toBe(
      true,
    );
  });

  it("matches an exact vitest range via the installed version, else skips with a notice", () => {
    write(
      "package.json",
      pkgText({ name: "a", devDependencies: { vitest: "^3.0.0" } }),
    );
    const r = adopt();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/skipped @vitest\/coverage-v8/);
    expect(readPkg().devDependencies["@vitest/coverage-v8"]).toBeUndefined();

    fs.mkdirSync(path.join(tmp, "node_modules/vitest"), { recursive: true });
    write(
      "node_modules/vitest/package.json",
      JSON.stringify({ version: "3.2.4" }),
    );
    adopt();
    expect(readPkg().devDependencies["@vitest/coverage-v8"]).toBe("3.2.4");
  });
});

describe("P2-2 compliance_typecheck", () => {
  const run = () =>
    spawnSync(process.execPath, [".compliance/tools/compliance_typecheck.js"], {
      cwd: tmp,
      encoding: "utf8",
    });

  it("is not applicable with no TypeScript files", () => {
    write("package.json", pkgText({ name: "a" }));
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/NOT APPLICABLE: no TypeScript files/);
  });

  it("fails with .ts files but no tsconfig.json", () => {
    write("src/a.ts", "export const a = 1;\n");
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/tsconfig\.json was found|none of tsconfig\.json/);
  });

  it("an Angular project needs tsconfig.app.json or tsconfig.spec.json", () => {
    write(
      "package.json",
      pkgText({ dependencies: { "@angular/core": "^19.0.0" } }),
    );
    write("tsconfig.json", "{}");
    write("src/a.ts", "export const a = 1;\n");
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/tsconfig\.app\.json, tsconfig\.spec\.json/);
  });
});

describe("P2-2 compliance_build", () => {
  const run = () =>
    spawnSync(process.execPath, [".compliance/tools/compliance_build.js"], {
      cwd: tmp,
      encoding: "utf8",
    });

  it("is not applicable with no build script", () => {
    write("package.json", pkgText({ name: "a" }));
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/NOT APPLICABLE: no build script/);
  });

  it("is not applicable when the build script calls ng and Angular is not declared", () => {
    write("package.json", pkgText({ scripts: { build: "ng build" } }));
    // node_modules must not matter: only package.json is consulted.
    fs.mkdirSync(path.join(tmp, "node_modules/@angular/core"), {
      recursive: true,
    });
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /NOT APPLICABLE: build script needs Angular, which this project does not declare/,
    );
  });

  it("runs the project's own build script and keeps its exit status", () => {
    write(
      "package.json",
      pkgText({ scripts: { build: 'node -e "process.exit(3)"' } }),
    );
    expect(run().status).toBe(3);
    write("package.json", pkgText({ scripts: { build: 'node -e "0"' } }));
    expect(run().status).toBe(0);
  });

  it("an Angular project fails when @angular/cli is not installed", () => {
    write(
      "package.json",
      pkgText({ dependencies: { "@angular/core": "^19.0.0" } }),
    );
    const r = run();
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/@angular\/cli is not installed/);
  });
});

describe("P2-2 permissions and protected paths", () => {
  it("allows each npm run compliance:* beside its plain script", () => {
    const { terminalAllowlist } = JSON.parse(
      fs.readFileSync(path.join(REPO, ".cursor/permissions.json"), "utf8"),
    );
    const plain = {
      typecheck: "compliance:typecheck",
      lint: "compliance:lint",
      build: "compliance:build",
      "format:check": "compliance:format:check",
      depcruise: "compliance:depcruise",
      audit: "compliance:audit",
      secrets: "compliance:secrets",
      semgrep: "compliance:semgrep",
      "audit:prod": "compliance:audit:prod",
    };
    for (const [name, alias] of Object.entries(plain)) {
      expect(isAllowlisted(`npm run ${name}`, terminalAllowlist)).toBe(true);
      expect(isAllowlisted(`npm run ${alias}`, terminalAllowlist)).toBe(true);
    }
    expect(isAllowlisted("npm run compliance:test", terminalAllowlist)).toBe(
      true,
    );
    expect(
      isAllowlisted(
        "npm run compliance:lint -- --max-warnings=0",
        terminalAllowlist,
      ),
    ).toBe(true);
  });

  it("protects tools/ scripts but not tools/bin", () => {
    expect(isProtectedFrameworkPath("tools/compliance_build.js")).toBe(true);
    expect(isProtectedFrameworkPath("/repo/tools/run.js")).toBe(true);
    expect(isProtectedFrameworkPath("tools/bin/gitleaks")).toBe(false);
    expect(
      isProtectedFrameworkPath(".compliance/tools/compliance_build.js"),
    ).toBe(true);
    expect(isProtectedFrameworkPath(".compliance/tools/bin/gitleaks")).toBe(
      false,
    );
  });
});
