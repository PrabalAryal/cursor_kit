/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
/* global beforeEach, afterEach -- vitest globals: true */
const { ESLint } = require("eslint");

const REPO = path.resolve(__dirname, "../..");
const RULE = "boundaries/dependencies";
const TIMEOUT = 60000;

// [file, extensionless relative import] — forbidden layer imports.
const FORBIDDEN = [
  ["src/controllers/bad-to-repo.ts", "../repositories/target"],
  ["src/services/bad-to-ctl.ts", "../controllers/target"],
  ["src/repositories/bad-to-ctl.ts", "../controllers/target"],
  ["src/repositories/bad-to-svc.ts", "../services/target"],
];
// Allowed layer imports.
const ALLOWED = [
  ["src/controllers/ok-to-svc.ts", "../services/target"],
  ["src/services/ok-to-repo.ts", "../repositories/target"],
];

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

/** Writes tmp/<rel> and returns its absolute path. */
function writeTmp(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

const importer = (spec) =>
  `import { x } from "${spec}";\nexport const y: number = x;\n`;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p1b2-"));
  process.chdir(tmp);
  for (const rel of [
    ".compliance/eslint.config.js",
    ".cursor/eslint/project-rules.js",
    ".cursor/eslint/profiles.js",
  ]) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(tmp, rel));
  }
  writeTmp(".compliance/compliance.profile.json", '{"profile":"express"}');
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
  for (const layer of ["controllers", "services", "repositories"]) {
    writeTmp(`src/${layer}/target.ts`, "export const x: number = 1;\n");
  }
  for (const [file, spec] of [...FORBIDDEN, ...ALLOWED]) {
    writeTmp(file, importer(spec));
  }
});

afterEach(() => {
  process.chdir(ORIGINAL_CWD);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Lints `files` in the fixture; returns { rel: [{ ruleId, severity }] }. */
async function lint(files) {
  const results = await newEslint().lintFiles(files);
  return Object.fromEntries(
    results.map((r) => [
      path.relative(tmp, r.filePath),
      r.messages.map(({ ruleId, severity }) => ({ ruleId, severity })),
    ]),
  );
}

describe("P1b-2 layer boundaries", () => {
  it(
    "errors on every forbidden extensionless layer import",
    async () => {
      const out = await lint(FORBIDDEN.map(([file]) => file));
      for (const [file] of FORBIDDEN) {
        expect(out[file]).toContainEqual({ ruleId: RULE, severity: 2 });
      }
    },
    TIMEOUT,
  );

  it(
    "allows controllers -> services and services -> repositories",
    async () => {
      const out = await lint(ALLOWED.map(([file]) => file));
      for (const [file] of ALLOWED) {
        expect(out[file].map((m) => m.ruleId)).not.toContain(RULE);
        expect(out[file].map((m) => m.ruleId)).not.toContain(
          "import/no-unresolved",
        );
      }
    },
    TIMEOUT,
  );

  it(
    "does not silently pass an unresolved layer import",
    async () => {
      writeTmp(
        "src/controllers/missing.ts",
        importer("../repositories/does-not-exist"),
      );
      const out = await lint(["src/controllers/missing.ts"]);
      expect(out["src/controllers/missing.ts"]).toContainEqual({
        ruleId: "import/no-unresolved",
        severity: 2,
      });
    },
    TIMEOUT,
  );

  it(
    "does not crash when the layer folders do not exist",
    async () => {
      fs.rmSync(path.join(tmp, "src"), { recursive: true });
      writeTmp("src/main.ts", "export const z: number = 1;\n");
      const out = await lint(["src/main.ts"]);
      expect(out["src/main.ts"].map((m) => m.ruleId)).not.toContain(RULE);
    },
    TIMEOUT,
  );
});
