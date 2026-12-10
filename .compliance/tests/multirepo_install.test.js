/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */
const {
  findKitNodeModules,
  findTool,
} = require("../../.cursor/hooks/scripts/lib/tool_bins");

const KIT = path.resolve(__dirname, "..");
let tmp;

function write(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mri-"));
  fs.mkdirSync(path.join(tmp, ".compliance", "tools"), { recursive: true });
  fs.copyFileSync(
    path.join(KIT, "setup.js"),
    path.join(tmp, ".compliance", "setup.js"),
  );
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

describe("multi-repo install mode", () => {
  it("auto-selects with apps below and no root package.json; touches no app or root package.json", () => {
    write("app-a/package.json", '{"name":"a"}\n');
    const r = setup();
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(tmp, "package.json"))).toBe(false);
    expect(fs.readFileSync(path.join(tmp, "app-a/package.json"), "utf8")).toBe(
      '{"name":"a"}\n',
    );
    const kitPkg = JSON.parse(
      fs.readFileSync(path.join(tmp, ".compliance/package.json"), "utf8"),
    );
    expect(kitPkg.devDependencies).toHaveProperty("eslint");
    expect(kitPkg.devDependencies).toHaveProperty("vitest");
    expect(kitPkg.devDependencies).toHaveProperty("typescript");
    expect(kitPkg.devDependencies).toHaveProperty(
      "@angular-eslint/eslint-plugin",
    );
  });

  it("--multi-repo works without apps; a root package.json keeps monorepo mode", () => {
    expect(setup("--multi-repo").status).toBe(0);
    expect(fs.existsSync(path.join(tmp, "package.json"))).toBe(false);
    fs.rmSync(path.join(tmp, ".compliance/package.json"));

    write("package.json", '{"name":"mono"}\n');
    write("app-a/package.json", "{}\n");
    expect(setup("--adopt").status).toBe(0);
    expect(fs.existsSync(path.join(tmp, ".compliance/package.json"))).toBe(
      false,
    );
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(tmp, "package.json"), "utf8"),
    );
    expect(rootPkg.scripts).toHaveProperty("compliance:lint");
  });

  it("default mode with a root package.json: kit-level install, root and apps untouched", () => {
    write("package.json", '{"name":"mono"}\n');
    write("app-a/package.json", "{}\n");
    const r = setup();
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(tmp, "package.json"), "utf8")).toBe(
      '{"name":"mono"}\n',
    );
    expect(fs.readFileSync(path.join(tmp, "app-a/package.json"), "utf8")).toBe(
      "{}\n",
    );
    const kitPkg = JSON.parse(
      fs.readFileSync(path.join(tmp, ".compliance/package.json"), "utf8"),
    );
    expect(kitPkg.devDependencies).toHaveProperty("eslint");
    expect(kitPkg.devDependencies).toHaveProperty("vitest");
    expect(fs.existsSync(path.join(tmp, "node_modules"))).toBe(false);
  });

  it("--multi-repo still refuses a root that has a package.json", () => {
    write("package.json", '{"name":"mono"}\n');
    const r = setup("--multi-repo");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/needs a root without package\.json/);
  });

  it("falls back to the kit folder's install for tool lookup", () => {
    expect(findKitNodeModules(tmp)).toBeNull();
    write(".compliance/package.json", "{}\n");
    write(".compliance/node_modules/.bin/eslint", "");
    expect(findKitNodeModules(tmp)).toBe(
      path.join(tmp, ".compliance", "node_modules"),
    );
    const app = path.join(tmp, "app-a");
    expect(findTool(tmp, "eslint", app)).toBe(
      path.join(tmp, ".compliance", "node_modules", ".bin", "eslint"),
    );
  });
});
