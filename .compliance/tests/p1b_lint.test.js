/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
/* global beforeEach, afterEach -- vitest globals: true */
const { ESLint } = require("eslint");

const REPO = path.resolve(__dirname, "../..");
const TYPED = [
  "@typescript-eslint/no-floating-promises",
  "@typescript-eslint/no-misused-promises",
  "@typescript-eslint/await-thenable",
];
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

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p1b-"));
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
  writeTmp(
    "src/app.ts",
    [
      "async function load(): Promise<number> {",
      "  return 1;",
      "}",
      "export async function run(): Promise<number> {",
      "  load();",
      "  if (load()) {",
      "    return 0;",
      "  }",
      "  const n = await 5;",
      '  console.log("x");',
      "  return n;",
      "}",
      "",
    ].join("\n"),
  );
  writeTmp(
    "src/logger.ts",
    "export const log = (m: string): void => {\n  console.log(m);\n};\n",
  );
  writeTmp(
    "src/app.test.ts",
    "async function load(): Promise<number> {\n  return 1;\n}\nexport function t(): void {\n  load();\n}\n",
  );
});

afterEach(() => {
  process.chdir(ORIGINAL_CWD);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Writes tmp/<rel> and returns its absolute path. */
function writeTmp(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

/** Lints `files` in the fixture; returns { rel: [{ ruleId, severity, line }] }. */
async function lint(files) {
  const eslint = newEslint();
  const results = await eslint.lintFiles(files);
  return Object.fromEntries(
    results.map((r) => [
      path.relative(tmp, r.filePath),
      r.messages.map(({ ruleId, severity, line }) => ({
        ruleId,
        severity,
        line,
      })),
    ]),
  );
}

const ruleIds = (messages) => messages.map((m) => m.ruleId);

describe("P1b type-checked lint", () => {
  it(
    "reports floating, misused and non-thenable awaits as errors in src",
    async () => {
      const app = (await lint(["src/app.ts"]))["src/app.ts"];
      const find = (ruleId) => app.find((m) => m.ruleId === ruleId);
      expect(find(TYPED[0])).toMatchObject({ severity: 2, line: 5 });
      expect(find(TYPED[1])).toMatchObject({ severity: 2, line: 6 });
      expect(find(TYPED[2])).toMatchObject({ severity: 2, line: 9 });
    },
    TIMEOUT,
  );

  it(
    "makes console an error except in logger.ts",
    async () => {
      const out = await lint(["src/app.ts", "src/logger.ts"]);
      expect(out["src/app.ts"]).toContainEqual({
        ruleId: "no-console",
        severity: 2,
        line: 10,
      });
      expect(ruleIds(out["src/logger.ts"])).not.toContain("no-console");
    },
    TIMEOUT,
  );

  it(
    "keeps console a warning outside src",
    async () => {
      writeTmp("tests/c.js", 'console.log("x");\n');
      const out = await lint(["tests/c.js"]);
      expect(out["tests/c.js"]).toContainEqual({
        ruleId: "no-console",
        severity: 1,
        line: 1,
      });
    },
    TIMEOUT,
  );

  it(
    "does not apply typed rules to tests or config files",
    async () => {
      writeTmp("tests/x.js", "async function f() {}\nf();\n");
      writeTmp("foo.config.js", "async function f() {}\nf();\n");
      const eslint = newEslint();
      for (const rel of ["src/app.test.ts", "tests/x.js", "foo.config.js"]) {
        const config = await eslint.calculateConfigForFile(path.join(tmp, rel));
        for (const rule of TYPED) expect(config.rules[rule]).toBeUndefined();
      }
      expect(
        (await eslint.calculateConfigForFile(path.join(tmp, "src/app.ts")))
          .rules[TYPED[0]],
      ).toEqual([2]);
      const out = await lint([
        "src/app.test.ts",
        "tests/x.js",
        "foo.config.js",
      ]);
      for (const messages of Object.values(out)) {
        for (const rule of TYPED) expect(ruleIds(messages)).not.toContain(rule);
      }
    },
    TIMEOUT,
  );

  it(
    "fails with an explicit marker instead of crashing when tsconfig.json is missing",
    async () => {
      fs.rmSync(path.join(tmp, "tsconfig.json"));
      const out = await lint(["src/app.ts", "src/logger.ts"]);
      for (const rel of ["src/app.ts", "src/logger.ts"]) {
        expect(out[rel]).toContainEqual({
          ruleId: "compliance/type-check-skipped",
          severity: 2,
          line: 1,
        });
        for (const rule of TYPED) expect(ruleIds(out[rel])).not.toContain(rule);
      }
    },
    TIMEOUT,
  );
});
