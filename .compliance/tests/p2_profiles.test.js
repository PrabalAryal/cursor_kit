/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */
const { ESLint } = require("eslint");
const {
  isProtectedFrameworkPath,
} = require("../../.cursor/hooks/scripts/lib/framework_paths");
const {
  findMissingProfile,
  classify,
} = require("../../.cursor/hooks/scripts/lib/compliance_gate");

const REPO = path.resolve(__dirname, "../..");
const GATE = path.join(REPO, ".cursor/hooks/scripts/lib/compliance_gate.js");
const RULE = "boundaries/dependencies";
const TIMEOUT = 60000;

const ORIGINAL_CWD = process.cwd();

let tmp;

// The lint config reads the project root from process.cwd(), so the fixture
// folder must be the working directory while ESLint runs.
function newEslint() {
  return new ESLint({
    cwd: tmp,
    overrideConfigFile: path.join(tmp, ".compliance/eslint.config.js"),
  });
}

function writeTmp(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

const profile = (name) =>
  writeTmp(
    ".compliance/compliance.profile.json",
    JSON.stringify({ profile: name }),
  );
const importer = (spec) =>
  `import { x } from "${spec}";\nexport const y: number = x;\n`;
const target = "export const x: number = 1;\n";

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p2p-"));
  process.chdir(tmp);
  for (const rel of [
    ".compliance/eslint.config.js",
    ".compliance/.dependency-cruiser.cjs",
    ".cursor/eslint/project-rules.js",
    ".cursor/eslint/profiles.js",
    ".compliance/setup.js",
  ]) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(tmp, rel));
  }
  fs.symlinkSync(
    path.join(REPO, "node_modules"),
    path.join(tmp, "node_modules"),
    "dir",
  );
  writeTmp(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "commonjs",
        types: [],
      },
      include: ["src"],
    }),
  );
});

afterEach(() => {
  process.chdir(ORIGINAL_CWD);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Lints `files`; returns { rel: [ruleId...] } (error-severity only when `errorsOnly`). */
async function lint(files) {
  const results = await newEslint().lintFiles(files);
  return Object.fromEntries(
    results.map((r) => [
      path.relative(tmp, r.filePath),
      r.messages.map((m) => m.ruleId),
    ]),
  );
}

function writeAll(files) {
  for (const [file, spec] of files)
    writeTmp(file, spec === null ? target : importer(spec));
}

function depcruiseRuleNames() {
  const out = spawnSync(
    process.execPath,
    [
      "-e",
      'console.log(JSON.stringify(require("./.compliance/.dependency-cruiser.cjs").forbidden.map((r) => r.name)))',
    ],
    { cwd: tmp, encoding: "utf8" },
  );
  return {
    status: out.status,
    names: out.status === 0 ? JSON.parse(out.stdout) : [],
    stderr: out.stderr,
  };
}

function depcruiseViolations() {
  const bin = path.join(
    REPO,
    "node_modules/dependency-cruiser/bin/dependency-cruise.mjs",
  );
  const out = spawnSync(
    process.execPath,
    [
      bin,
      "src",
      "--config",
      ".compliance/.dependency-cruiser.cjs",
      "--output-type",
      "json",
    ],
    {
      cwd: tmp,
      encoding: "utf8",
    },
  );
  const report = JSON.parse(out.stdout);
  return report.summary.violations
    .filter((v) => v.rule.severity === "error")
    .map((v) => v.rule.name);
}

describe("P2-3b angular profile", () => {
  const FORBIDDEN = [
    ["src/app/shared/bad-to-features.ts", "../features/a/target"],
    ["src/app/shared/bad-to-core.ts", "../core/target"],
    ["src/app/core/bad-to-features.ts", "../features/a/target"],
    ["src/app/features/a/bad-to-b.ts", "../b/target"],
  ];
  const ALLOWED = [
    ["src/app/features/a/ok-to-shared.ts", "../../shared/target"],
    ["src/app/features/a/ok-to-core.ts", "../../core/target"],
    ["src/app/features/a/ok-to-self.ts", "./target"],
    ["src/app/core/ok-to-shared.ts", "../shared/target"],
  ];

  beforeEach(() => {
    profile("angular");
    for (const dir of ["core", "shared", "features/a", "features/b"]) {
      writeTmp(`src/app/${dir}/target.ts`, target);
    }
    writeAll([...FORBIDDEN, ...ALLOWED]);
  });

  it(
    "errors on shared->core, shared->features, core->features and feature->feature",
    async () => {
      const out = await lint(FORBIDDEN.map(([file]) => file));
      for (const [file] of FORBIDDEN) expect(out[file]).toContain(RULE);
    },
    TIMEOUT,
  );

  it(
    "allows feature->shared, feature->core, feature->itself and core->shared",
    async () => {
      const out = await lint(ALLOWED.map(([file]) => file));
      for (const [file] of ALLOWED) {
        expect(out[file]).not.toContain(RULE);
        expect(out[file]).not.toContain("import/no-unresolved");
      }
    },
    TIMEOUT,
  );

  // JS fixtures: the installed typescript (6.x) is outside dependency-cruiser's
  // supported range, so it does not analyse .ts files here.
  it("dependency-cruiser flags every forbidden import and none of the allowed", () => {
    fs.rmSync(path.join(tmp, "src"), { recursive: true });
    const imports = [...FORBIDDEN, ...ALLOWED].map(([file, spec]) => [
      file.replace(/\.ts$/, ".js"),
      spec,
    ]);
    for (const dir of ["core", "shared", "features/a", "features/b"]) {
      writeTmp(`src/app/${dir}/target.js`, "module.exports = 1;\n");
    }
    for (const [file, spec] of imports) {
      writeTmp(file, `module.exports = require("${spec}.js");\n`);
    }
    const names = depcruiseViolations();
    expect(names.sort()).toEqual([
      "core-no-features-import",
      "features-no-cross-import",
      "shared-no-core-import",
      "shared-no-features-import",
    ]);
  });
});

describe("P2-3b express profile", () => {
  beforeEach(() => {
    profile("express");
    for (const layer of ["controllers", "services", "repositories"]) {
      writeTmp(`src/${layer}/target.ts`, target);
    }
    writeAll([
      ["src/controllers/bad-to-repo.ts", "../repositories/target"],
      ["src/controllers/ok-to-svc.ts", "../services/target"],
    ]);
  });

  it(
    "errors on controller->repository and allows controller->service",
    async () => {
      const out = await lint([
        "src/controllers/bad-to-repo.ts",
        "src/controllers/ok-to-svc.ts",
      ]);
      expect(out["src/controllers/bad-to-repo.ts"]).toContain(RULE);
      expect(out["src/controllers/ok-to-svc.ts"]).not.toContain(RULE);
    },
    TIMEOUT,
  );

  it(
    "keeps Angular rules off and naming on",
    async () => {
      writeTmp("src/ui/Bad_Name.ts", target);
      const out = await lint(["src/ui/Bad_Name.ts"]);
      expect(out["src/ui/Bad_Name.ts"]).toContain(
        "check-file/filename-naming-convention",
      );
      const config =
        await newEslint().calculateConfigForFile("src/ui/Bad_Name.ts");
      expect(
        Object.keys(config.rules).filter((id) =>
          id.startsWith("@angular-eslint/"),
        ),
      ).toEqual([]);
    },
    TIMEOUT,
  );

  it("dependency-cruiser has the three express layer rules", () => {
    const { names } = depcruiseRuleNames();
    expect(names).toEqual(
      expect.arrayContaining([
        "controllers-no-repositories-import",
        "services-no-controllers-import",
        "repositories-no-controllers-import",
        "repositories-no-services-import",
      ]),
    );
  });
});

describe("P2-3b generic profile", () => {
  async function checkGeneric() {
    writeTmp("src/controllers/target.ts", target);
    writeTmp("src/repositories/target.ts", target);
    writeTmp("src/controllers/Bad_Name.ts", importer("../repositories/target"));
    const eslint = newEslint();
    const config = await eslint.calculateConfigForFile(
      "src/controllers/Bad_Name.ts",
    );
    const ids = Object.keys(config.rules);
    expect(ids.filter((id) => id.startsWith("boundaries/"))).toEqual([]);
    expect(ids.filter((id) => id.startsWith("@angular-eslint/"))).toEqual([]);
    expect(ids.filter((id) => id.startsWith("check-file/"))).toEqual([]);
    // Still applied in generic.
    expect(ids).toContain("@typescript-eslint/no-floating-promises");
    expect(ids).toContain("@typescript-eslint/naming-convention");
    expect(config.rules["no-console"][0]).toBe(2);
    const out = await lint(["src/controllers/Bad_Name.ts"]);
    expect(out["src/controllers/Bad_Name.ts"]).not.toContain(RULE);
    return depcruiseRuleNames().names;
  }

  it(
    "with an explicit generic profile registers no layer, Angular or naming rule",
    async () => {
      profile("generic");
      expect(await checkGeneric()).toEqual(["no-circular", "no-orphans"]);
    },
    TIMEOUT,
  );

  it(
    "with no profile file behaves as generic",
    async () => {
      expect(await checkGeneric()).toEqual(["no-circular", "no-orphans"]);
    },
    TIMEOUT,
  );
});

describe("P2-3b unknown or broken profile fails loudly", () => {
  it.each([
    [
      "an unknown value",
      '{"profile":"react"}',
      /unknown profile "react".*generic, express, angular/,
    ],
    ["a missing key", "{}", /unknown profile undefined/],
    ["invalid JSON", "{nope", /invalid JSON/],
  ])(
    "lint config throws for %s",
    async (_label, text, message) => {
      writeTmp(".compliance/compliance.profile.json", text);
      writeTmp("src/a.ts", target);
      await expect(lint(["src/a.ts"])).rejects.toThrow(message);
    },
    TIMEOUT,
  );

  it("dependency-cruiser config throws for an unknown profile", () => {
    writeTmp(".compliance/compliance.profile.json", '{"profile":"react"}');
    const { status, stderr } = depcruiseRuleNames();
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/unknown profile "react"/);
  });
});

describe("P2-3b setup detection", () => {
  const setup = () =>
    spawnSync(process.execPath, [".compliance/setup.js", "--no-install"], {
      cwd: tmp,
      encoding: "utf8",
    });
  const read = () =>
    fs.readFileSync(
      path.join(tmp, ".compliance/compliance.profile.json"),
      "utf8",
    );

  beforeEach(() => {
    // The shared beforeEach copies configs and a tsconfig; setup needs only tools/.
    fs.mkdirSync(path.join(tmp, ".compliance/tools"), { recursive: true });
    for (const tool of ["compliance_typecheck.js", "compliance_build.js"]) {
      fs.copyFileSync(
        path.join(REPO, ".compliance/tools", tool),
        path.join(tmp, ".compliance/tools", tool),
      );
    }
  });

  it.each([
    [
      "angular",
      { dependencies: { "@angular/core": "^22.0.0", express: "^5.0.0" } },
      null,
      "@angular/core is declared",
    ],
    [
      "express",
      { dependencies: { express: "^5.0.0" } },
      null,
      "express is declared",
    ],
    [
      "express",
      { name: "x" },
      "src/controllers/a.ts",
      "src/controllers exists",
    ],
    ["generic", { name: "x" }, null, "no @angular/core"],
  ])("detects %s", (expected, pkg, extraFile, why) => {
    writeTmp("package.json", `${JSON.stringify(pkg)}\n`);
    if (extraFile) writeTmp(extraFile, target);
    const r = setup();
    expect(r.status).toBe(0);
    expect(JSON.parse(read())).toEqual({ profile: expected });
    expect(r.stdout).toContain(`profile "${expected}"`);
    expect(r.stdout).toContain(why);
  });

  it("detects generic when there is no package.json at all", () => {
    expect(setup().status).toBe(0);
    expect(JSON.parse(read())).toEqual({ profile: "generic" });
  });

  it("a second run changes nothing", () => {
    writeTmp("package.json", '{"dependencies":{"express":"^5.0.0"}}\n');
    setup();
    const files = [".compliance/compliance.profile.json", "package.json"];
    const before = files.map((f) => fs.readFileSync(path.join(tmp, f), "utf8"));
    const second = setup();
    expect(second.status).toBe(0);
    expect(second.stdout).toContain("kept as is");
    expect(
      files.map((f) => fs.readFileSync(path.join(tmp, f), "utf8")),
    ).toEqual(before);
  });

  it("never overwrites an existing file, even an unknown or invalid one", () => {
    writeTmp("package.json", '{"dependencies":{"@angular/core":"^22.0.0"}}\n');
    for (const text of [
      '{"profile":"express"}',
      '{"profile":"react"}',
      "{nope",
    ]) {
      writeTmp(".compliance/compliance.profile.json", text);
      expect(setup().status).toBe(0);
      expect(read()).toBe(text);
    }
  });
});

describe("P2-3b protection", () => {
  it("protects the profile file and .cursor/eslint at the repo root only", () => {
    expect(
      isProtectedFrameworkPath(path.join(tmp, "compliance.profile.json"), tmp),
    ).toBe(true);
    expect(
      isProtectedFrameworkPath(
        path.join(tmp, ".cursor/eslint/profiles.js"),
        tmp,
      ),
    ).toBe(true);
    expect(
      isProtectedFrameworkPath(
        path.join(tmp, ".cursor/eslint/project-rules.js"),
        tmp,
      ),
    ).toBe(true);
    expect(
      isProtectedFrameworkPath(
        path.join(tmp, "src/compliance.profile.json"),
        tmp,
      ),
    ).toBe(false);
    expect(isProtectedFrameworkPath("compliance.profile.json")).toBe(true);
    expect(
      isProtectedFrameworkPath(
        path.join(tmp, ".compliance/compliance.profile.json"),
        tmp,
      ),
    ).toBe(true);
    expect(
      isProtectedFrameworkPath(
        path.join(tmp, "src/.compliance/compliance.profile.json"),
        tmp,
      ),
    ).toBe(false);
  });

  it("lists .cursor/eslint and the kit folder in CODEOWNERS", () => {
    const owners = fs.readFileSync(
      path.join(REPO, ".github/CODEOWNERS"),
      "utf8",
    );
    expect(owners).toMatch(/^\/\.cursor\/eslint\/\s+@/m);
    expect(owners).toMatch(/^\/\.compliance\/\s+@/m);
  });
});

describe("P2-3b CI gate: missing profile", () => {
  it("findMissingProfile is critical only when src/ exists and the file is absent", () => {
    expect(findMissingProfile(tmp)).toEqual([]);
    fs.mkdirSync(path.join(tmp, "src"));
    const [finding] = findMissingProfile(tmp);
    expect(classify([finding]).critical).toEqual([finding]);
    profile("generic");
    expect(findMissingProfile(tmp)).toEqual([]);
  });

  function git(...args) {
    return spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      {
        cwd: tmp,
        encoding: "utf8",
      },
    );
  }

  function ci(withProfile) {
    git("init", "-q", "-b", "main");
    writeTmp("README.md", "base\n");
    git("add", "README.md");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "change");
    writeTmp("src/index.ts", target);
    writeTmp("src/index.test.ts", target);
    if (withProfile) profile("generic");
    git("add", "src");
    if (withProfile) git("add", ".compliance/compliance.profile.json");
    git("commit", "-q", "-m", "change");
    const env = {
      ...process.env,
      COMPLIANCE_BASE_REF: "main",
      GITHUB_EVENT_NAME: "push",
    };
    delete env.COMPLIANCE_FRAMEWORK_OK;
    delete env.BUILD_REASON;
    delete env.SYSTEM_PULLREQUEST_TARGETBRANCH;
    return spawnSync(process.execPath, [GATE, "--ci"], {
      cwd: tmp,
      encoding: "utf8",
      env,
    });
  }

  it("compliance_gate --ci blocks when src/ exists without the profile file", () => {
    const r = ci(false);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Blocked by commit compliance policy");
    expect(r.stderr).toContain("Missing compliance profile");
  });

  it("compliance_gate --ci raises no profile finding when the file exists", () => {
    const r = ci(true);
    expect(r.stderr).not.toContain("Missing compliance profile");
  });

  it("ignores profiles/<app>.json when the kit folder is inside the repo", () => {
    fs.mkdirSync(path.join(tmp, "src"));
    writeTmp(
      path.join(".compliance", "profiles", `${path.basename(tmp)}.json`),
      '{"profile":"express"}\n',
    );
    const [finding] = findMissingProfile(tmp);
    expect(finding).toContain("Missing compliance profile");
  });
});

describe("findMissingProfile when the kit is outside the checkout", () => {
  const LIB = path.join(REPO, ".cursor/hooks/scripts/lib");

  function git(cwd, args) {
    const result = spawnSync(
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
      { cwd, encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    return result;
  }

  /**
   * Copies this gate into a temp kit (dotted or undotted names) and scans
   * a separate git repo named billing. `layout` is "parent" or "sibling".
   */
  function runOutside({ layout, cursorName, kitName, files }) {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "p2-kit-")),
    );
    try {
      const kitRoot = layout === "parent" ? root : path.join(root, "kit");
      const app = path.join(root, "billing");
      const libDest = path.join(kitRoot, cursorName, "hooks", "scripts", "lib");
      fs.mkdirSync(path.dirname(libDest), { recursive: true });
      fs.cpSync(LIB, libDest, { recursive: true });
      fs.mkdirSync(path.join(kitRoot, kitName), { recursive: true });
      for (const [rel, text] of Object.entries(files)) {
        const target = path.join(kitRoot, kitName, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, text);
      }
      fs.mkdirSync(path.join(app, "src"), { recursive: true });
      fs.writeFileSync(path.join(app, "README.md"), "base\n");
      git(app, ["init", "-q", "-b", "main"]);
      git(app, ["add", "README.md"]);
      git(app, ["commit", "-q", "-m", "base"]);
      git(app, ["checkout", "-q", "-b", "change"]);
      fs.writeFileSync(path.join(app, "README.md"), "head\n");
      git(app, ["add", "README.md"]);
      git(app, ["commit", "-q", "-m", "change"]);
      const env = {
        ...process.env,
        COMPLIANCE_BASE_REF: "main",
        GITHUB_EVENT_NAME: "push",
      };
      delete env.COMPLIANCE_FRAMEWORK_OK;
      delete env.BUILD_REASON;
      delete env.SYSTEM_PULLREQUEST_TARGETBRANCH;
      return spawnSync(process.execPath, [path.join(libDest, "compliance_gate.js"), "--ci"], {
        cwd: app,
        encoding: "utf8",
        env,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("accepts a profile that lives in the kit folder outside the repo", () => {
    const result = runOutside({
      layout: "parent",
      cursorName: ".cursor",
      kitName: ".compliance",
      files: { "compliance.profile.json": '{"profile":"generic"}\n' },
    });
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("Missing compliance profile");
  });

  it("still findings when no profile exists in the repo or the kit", () => {
    const result = runOutside({
      layout: "sibling",
      cursorName: ".cursor",
      kitName: ".compliance",
      files: { "profiles/other.json": '{"profile":"express"}\n' },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Missing compliance profile");
  });

  it("per-app profile file wins over the shared one", () => {
    const result = runOutside({
      layout: "parent",
      cursorName: "cursor",
      kitName: "compliance",
      files: {
        "profiles/billing.json": '{"profile":"express"}\n',
        "profiles/other.json": '{"profile":"angular"}\n',
      },
    });
    expect(result.status).toBe(0);
    expect(result.stderr).not.toContain("Missing compliance profile");
  });
});
