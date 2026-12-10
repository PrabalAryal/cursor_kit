/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JavaScript test file; return types cannot be annotated */
/* eslint-disable security/detect-non-literal-fs-filename -- fixture paths are built from an fs.mkdtempSync temp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
import { beforeEach, afterEach } from "vitest";
const { resolve, planApps } = require("../../.cursor/hooks/scripts/lib/workspace");

let kit;

function write(rel, content = "") {
  const file = path.join(kit, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

beforeEach(() => {
  kit = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-")));
  fs.mkdirSync(path.join(kit, ".compliance"));
  fs.mkdirSync(path.join(kit, ".cursor"));
});

afterEach(() => {
  fs.rmSync(kit, { recursive: true, force: true });
});

describe("workspace.resolve", () => {
  it("monorepo: kitRoot is the app and the existing profile file is read", () => {
    write("package.json", "{}");
    write("src/a.ts");
    write(".compliance/compliance.profile.json", '{"profile":"express"}');
    const r = resolve({ filePath: path.join(kit, "src/a.ts"), kitRoot: kit });
    expect(r).toEqual({
      mode: "monorepo",
      kitRoot: kit,
      appRoot: kit,
      srcRoot: path.join(kit, "src"),
      profile: "express",
    });
  });

  it("multirepo: picks the nearest app and detects each profile", () => {
    write("ui/package.json", '{"dependencies":{"@angular/core":"1"}}');
    write("ui/src/app.ts");
    write("api/package.json", '{"dependencies":{"express":"4"}}');
    write("api/src/x.ts");
    const ui = resolve({ filePath: path.join(kit, "ui/src/app.ts"), kitRoot: kit });
    const api = resolve({ filePath: path.join(kit, "api/src/x.ts"), kitRoot: kit });
    expect(ui).toMatchObject({ mode: "multirepo", appRoot: path.join(kit, "ui"), profile: "angular" });
    expect(api).toMatchObject({ mode: "multirepo", appRoot: path.join(kit, "api"), profile: "express" });
  });

  it("multirepo: a profiles/<app>.json file wins over detection", () => {
    write("api/package.json", '{"dependencies":{"express":"4"}}');
    write(".compliance/profiles/api.json", '{"profile":"generic"}');
    const r = resolve({ cwd: path.join(kit, "api"), kitRoot: kit });
    expect(r.profile).toBe("generic");
  });

  it("mixed: workspace.json overrides the walk-up for a listed app", () => {
    write("apis/x/package.json", "{}");
    write("apis/x/sub/package.json", "{}");
    write("apis/x/sub/f.ts");
    write("other/package.json", "{}");
    write("other/f.ts");
    write(".compliance/workspace.json", '{"apps":[{"path":"apis/x"}]}');
    const listed = resolve({ filePath: path.join(kit, "apis/x/sub/f.ts"), kitRoot: kit });
    const walked = resolve({ filePath: path.join(kit, "other/f.ts"), kitRoot: kit });
    expect(listed.appRoot).toBe(path.join(kit, "apis/x"));
    expect(walked.appRoot).toBe(path.join(kit, "other"));
  });

  it("workspace: README and kit files have no app", () => {
    write("README.md");
    write("app/package.json", "{}");
    const readme = resolve({ filePath: path.join(kit, "README.md"), kitRoot: kit });
    const kitFile = resolve({ filePath: path.join(kit, ".compliance/x.js"), kitRoot: kit });
    expect(readme).toMatchObject({ mode: "workspace", appRoot: null, srcRoot: null });
    expect(kitFile).toMatchObject({ mode: "workspace", appRoot: null });
  });

  it("workspace: the kit folder's own package.json is kit-level, never an app", () => {
    write(".compliance/package.json", '{"name":"compliance-kit-deps"}');
    write(".compliance/node_modules/eslint/index.js");
    write("app/package.json", "{}");
    for (const rel of [
      ".compliance/package.json",
      ".compliance/node_modules/eslint/index.js",
    ]) {
      const r = resolve({ filePath: path.join(kit, rel), kitRoot: kit });
      expect(r).toMatchObject({ mode: "workspace", appRoot: null });
    }
  });

  it("app without src: srcRoot is null and nothing throws", () => {
    write("app/package.json", "{}");
    const r = resolve({ cwd: path.join(kit, "app"), kitRoot: kit });
    expect(r).toMatchObject({ appRoot: path.join(kit, "app"), srcRoot: null, profile: "generic" });
  });

  it("outside the kit: returns an error, never kitRoot", () => {
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "out-")));
    try {
      const r = resolve({ filePath: path.join(other, "f.ts"), kitRoot: kit });
      expect(r.error).toBeTruthy();
      expect(r.reason).toBeTruthy();
      expect(r.kitRoot).toBeUndefined();
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("unresolvable: no inputs gives an error", () => {
    const r = resolve({ kitRoot: kit });
    expect(r.error).toBeTruthy();
    expect(r.appRoot).toBeUndefined();
  });

  it("nested repos under a base with package.json: each repo is its own multirepo app", () => {
    write("package.json", "{}");
    write("README.md");
    write("Apis/x/.git/HEAD");
    write("Apis/x/package.json", '{"dependencies":{"express":"4"}}');
    write("Apis/x/src/a.ts");
    write("Frontend/portal/.git/HEAD");
    write("Frontend/portal/package.json", '{"dependencies":{"@angular/core":"1"}}');
    write("Frontend/portal/src/b.ts");
    const x = resolve({ filePath: path.join(kit, "Apis/x/src/a.ts"), kitRoot: kit });
    const p = resolve({ filePath: path.join(kit, "Frontend/portal/src/b.ts"), kitRoot: kit });
    const base = resolve({ filePath: path.join(kit, "README.md"), kitRoot: kit });
    expect(x).toMatchObject({ mode: "multirepo", appRoot: path.join(kit, "Apis/x"), profile: "express" });
    expect(p).toMatchObject({ mode: "multirepo", appRoot: path.join(kit, "Frontend/portal"), profile: "angular" });
    expect(base).toMatchObject({ mode: "monorepo", appRoot: kit });
  });

  it("nested repos: planApps groups per repo and keeps base files with the base", () => {
    write("package.json", "{}");
    write("README.md");
    write("Apis/x/.git/HEAD");
    write("Apis/x/package.json", "{}");
    const plan = planApps(["Apis/x/a.ts", "README.md"], kit);
    expect(plan.layout).toBe("multirepo");
    expect(plan.groups.map((g) => g.appRoot).sort()).toEqual([kit, path.join(kit, "Apis/x")].sort());
  });

  it("base with package.json and no nested repos stays monorepo", () => {
    write("package.json", "{}");
    write("src/a.ts");
    const r = resolve({ filePath: path.join(kit, "src/a.ts"), kitRoot: kit });
    expect(r).toMatchObject({ mode: "monorepo", appRoot: kit });
    expect(planApps(["src/a.ts"], kit).layout).toBe("single");
  });

  it("monorepo packages without nested .git are unchanged", () => {
    write("package.json", "{}");
    write("packages/a/package.json", "{}");
    write("packages/a/src/i.ts");
    const r = resolve({ filePath: path.join(kit, "packages/a/src/i.ts"), kitRoot: kit });
    expect(r).toMatchObject({ mode: "monorepo", appRoot: kit });
    expect(planApps(["packages/a/src/i.ts"], kit).layout).toBe("single");
  });

  it("falls back to cwd then workspaceRoots[0]", () => {
    write("a/package.json", "{}");
    write("b/package.json", "{}");
    const both = resolve({ cwd: path.join(kit, "a"), workspaceRoots: [path.join(kit, "b")], kitRoot: kit });
    const rootsOnly = resolve({ workspaceRoots: [path.join(kit, "b")], kitRoot: kit });
    expect(both.appRoot).toBe(path.join(kit, "a"));
    expect(rootsOnly.appRoot).toBe(path.join(kit, "b"));
  });
});
