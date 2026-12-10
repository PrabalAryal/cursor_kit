/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
/* global beforeEach, afterEach -- vitest globals: true */
const { ESLint } = require("eslint");

const REPO = path.resolve(__dirname, "../..");
const TIMEOUT = 60000;
const projectRules = require("../../.cursor/eslint/project-rules.js");
const angularTs = require("@angular-eslint/eslint-plugin");
const angularTpl = require("@angular-eslint/eslint-plugin-template");

const FILE_RULE = "check-file/filename-naming-convention";
const FOLDER_RULE = "check-file/folder-naming-convention";
// Project-specific selector/prefix/suffix rules: must never be enabled.
const PROJECT_SPECIFIC = [
  "component-selector",
  "directive-selector",
  "pipe-prefix",
  "use-component-selector",
  "component-class-suffix",
  "directive-class-suffix",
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

function writeTmp(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p1b3-"));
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

const ok = "export const a: number = 1;\n";

describe("P1b-3 naming (check-file)", () => {
  it(
    "warns on bad file and folder names, accepts good ones",
    async () => {
      writeTmp("src/good-dir/user-list.service.ts", ok);
      writeTmp("src/good-dir/user-list.spec.ts", ok);
      writeTmp("src/good-dir/user-list.test.ts", ok);
      writeTmp("src/good-dir/foo.helper.ts", ok); // any middle extension
      writeTmp("src/good-dir/BadFile.ts", ok);
      writeTmp("src/good-dir/snake_case.ts", ok);
      writeTmp("src/BadDir/fine-name.ts", ok);
      const r = await lint(["src"]);
      const ids = (rel) => r[path.join(...rel.split("/"))].map((m) => m.ruleId);
      for (const good of [
        "src/good-dir/user-list.service.ts",
        "src/good-dir/user-list.spec.ts",
        "src/good-dir/user-list.test.ts",
        "src/good-dir/foo.helper.ts",
      ]) {
        expect(ids(good)).not.toContain(FILE_RULE);
        expect(ids(good)).not.toContain(FOLDER_RULE);
      }
      expect(ids("src/good-dir/BadFile.ts")).toContain(FILE_RULE);
      expect(ids("src/good-dir/snake_case.ts")).toContain(FILE_RULE);
      expect(ids("src/BadDir/fine-name.ts")).toContain(FOLDER_RULE);
      const sev = [...Object.values(r)]
        .flat()
        .filter((m) => m.ruleId && m.ruleId.startsWith("check-file/"))
        .map((m) => m.severity);
      expect(sev.length).toBeGreaterThan(0);
      expect(new Set(sev)).toEqual(new Set([1])); // warn, never error
    },
    TIMEOUT,
  );

  it(
    "does not check names outside src/",
    async () => {
      writeTmp("tools/Bad_Name.js", ok);
      const r = await lint(["tools"]);
      const msgs = Object.values(r)
        .flat()
        .map((m) => m.ruleId);
      expect(msgs.filter((id) => id && id.startsWith("check-file/"))).toEqual(
        [],
      );
    },
    TIMEOUT,
  );
});

describe("P1b-3 Angular rules fire", () => {
  it(
    "reports an Angular .ts violation",
    async () => {
      // Angular rules are on only in the angular profile.
      writeTmp(".compliance/compliance.profile.json", '{"profile":"angular"}');
      writeTmp(
        "src/ui/box.component.ts",
        "export function Component(_o: object): ClassDecorator {\n" +
          "  return () => undefined;\n}\n" +
          '@Component({ selector: "x" })\n' +
          "export class Box {\n  ngOnInit(): void {}\n}\n",
      );
      const r = await lint(["src/ui/box.component.ts"]);
      const ids = Object.values(r)
        .flat()
        .map((m) => m.ruleId);
      expect(ids).toContain("@angular-eslint/no-empty-lifecycle-method");
    },
    TIMEOUT,
  );

  it(
    "reports an Angular template violation",
    async () => {
      // Angular rules are on only in the angular profile.
      writeTmp(".compliance/compliance.profile.json", '{"profile":"angular"}');
      writeTmp("src/ui/box.component.html", '<div [hidden]="a == b"></div>\n');
      const r = await lint(["src/ui/box.component.html"]);
      const ids = Object.values(r)
        .flat()
        .map((m) => m.ruleId);
      expect(ids).toContain("@angular-eslint/template/eqeqeq");
    },
    TIMEOUT,
  );
});

describe("P1b-3 pinned Angular rule lists", () => {
  const cases = [
    ["ts", projectRules.angularRules, angularTs.rules, "@angular-eslint/"],
    [
      "template",
      projectRules.angularTemplateRules,
      angularTpl.rules,
      "@angular-eslint/template/",
    ],
  ];

  for (const [label, listed, installed, prefix] of cases) {
    it(`every listed ${label} rule exists in the installed plugin`, () => {
      const names = Object.keys(listed);
      expect(names.length).toBeGreaterThan(0);
      for (const full of names) {
        const name = full.slice(prefix.length);
        expect(Object.keys(installed)).toContain(name);
      }
    });

    it(`every listed ${label} rule exposes create and meta`, () => {
      for (const full of Object.keys(listed)) {
        const rule = installed[full.slice(prefix.length)];
        expect(typeof rule.create).toBe("function");
        expect(rule.meta).toBeDefined();
      }
    });

    it(`no selector/prefix rule is enabled in the ${label} list`, () => {
      const bad = Object.keys(listed).filter((full) =>
        PROJECT_SPECIFIC.includes(full.slice(prefix.length)),
      );
      expect(bad).toEqual([]);
    });
  }

  it("the naming config is a single constant at warn severity", () => {
    expect(projectRules.NAMING_PATTERNS.files).toBeDefined();
    expect(projectRules.NAMING_PATTERNS.folders).toBeDefined();
    for (const cfg of Object.values(projectRules.namingRules)) {
      expect(cfg[0]).toBe("warn");
    }
  });
});
