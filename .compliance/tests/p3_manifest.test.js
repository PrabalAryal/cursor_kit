/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir or the repo */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */

const REPO = path.resolve(__dirname, "../..");
const KIT = path.join(REPO, ".compliance");

let tmp;

const read = (rel) => fs.readFileSync(path.join(tmp, rel), "utf8");
const readJson = (rel) => JSON.parse(read(rel));

function write(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}

/** Relative path -> content for every file under `dir`, skipping `skip` names. */
function snapshot(dir, skip = [".git", "node_modules"]) {
  const out = new Map();
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (skip.includes(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.set(path.relative(dir, full), fs.readFileSync(full, "utf8"));
    }
  };
  walk(dir);
  return out;
}

/** Files that are new or different in `after` compared with `before`. */
function changedFiles(before, after) {
  return [...after.keys()].filter((rel) => before.get(rel) !== after.get(rel));
}

/** Changed files that setup is not allowed to write (empty when all is well). */
function outsideAllowlist(changed, manifest, extraInsideKit = []) {
  const insideKit = new Set([
    ".compliance/compliance.profile.json",
    ".compliance/MANIFEST.json",
    ...extraInsideKit,
  ]);
  return changed.filter((rel) =>
    rel.startsWith(".compliance/")
      ? !insideKit.has(rel)
      : !manifest.setupWrites.includes(rel),
  );
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p32-"));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function makeProject(dependencies) {
  fs.mkdirSync(path.join(tmp, ".compliance"), { recursive: true });
  for (const file of ["setup.js", "VERSION"]) {
    fs.copyFileSync(path.join(KIT, file), path.join(tmp, ".compliance", file));
  }
  fs.cpSync(
    path.join(KIT, "githooks"),
    path.join(tmp, ".compliance/githooks"),
    {
      recursive: true,
    },
  );
  write(
    "package.json",
    JSON.stringify({ name: "app", version: "1.0.0", dependencies }),
  );
  write("src/own.txt", "the project's own file\n");
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: tmp });
}

function runSetup(...args) {
  return spawnSync(
    process.execPath,
    [".compliance/setup.js", "--no-install", ...args],
    { cwd: tmp, encoding: "utf8" },
  );
}

// Default mode also writes the kit-level install files inside the kit folder.
const KIT_INSTALL_FILES = [
  ".compliance/package.json",
  ".compliance/.gitignore",
];

const sorted = (list) => [...list].sort();

describe("P3-2 MANIFEST.json matches what setup changes", () => {
  it.each([
    ["express", { express: "^5.0.0" }, false],
    ["angular", { "@angular/core": "^22.0.0" }, true],
  ])(
    "%s: --adopt: package.json keys, .gitignore block and hooks path",
    (_name, dependencies, angular) => {
      makeProject(dependencies);
      const before = snapshot(tmp);
      const first = runSetup("--adopt");
      expect(first.status).toBe(0);

      const manifest = readJson(".compliance/MANIFEST.json");
      const pkg = readJson("package.json");
      const m = manifest.packageJson;

      const scripts = [...m.scripts, ...(angular ? m.scriptsAngularOnly : [])];
      expect(sorted(Object.keys(pkg.scripts))).toEqual(sorted(scripts));

      const devDeps = [
        ...m.devDependencies,
        ...m.devDependenciesVitest,
        ...(angular ? m.devDependenciesAngularOnly : []),
      ];
      expect(sorted(Object.keys(pkg.devDependencies))).toEqual(sorted(devDeps));

      expect(read(".gitignore")).toBe(
        `${manifest.gitignoreBlock.join("\n")}\n`,
      );

      const hooksPath = spawnSync(
        "git",
        ["config", "--get", "core.hooksPath"],
        {
          cwd: tmp,
          encoding: "utf8",
        },
      ).stdout.trim();
      expect(manifest.gitConfig).toEqual({ "core.hooksPath": hooksPath });

      expect(manifest.version).toBe(read(".compliance/VERSION").trim());
      expect(read("src/own.txt")).toBe("the project's own file\n");
      expect(
        outsideAllowlist(changedFiles(before, snapshot(tmp)), manifest),
      ).toEqual([]);
    },
    60000,
  );

  it.each([
    ["express", { express: "^5.0.0" }],
    ["angular", { "@angular/core": "^22.0.0" }],
  ])(
    "%s: default mode leaves package.json alone and lists only .gitignore",
    (_name, dependencies) => {
      makeProject(dependencies);
      const before = snapshot(tmp);
      expect(runSetup().status).toBe(0);

      const manifest = readJson(".compliance/MANIFEST.json");
      expect(manifest.setupWrites).toEqual([".gitignore"]);
      expect(read("package.json")).toBe(before.get("package.json"));
      expect(read(".gitignore")).toBe(
        `${manifest.gitignoreBlock.join("\n")}\n`,
      );
      const kitPkg = readJson(".compliance/package.json");
      for (const name of [...manifest.packageJson.devDependencies, "vitest"]) {
        expect(kitPkg.devDependencies).toHaveProperty(name);
      }
      expect(read("src/own.txt")).toBe("the project's own file\n");
      const changed = changedFiles(before, snapshot(tmp));
      expect(changed).toContain(".compliance/package.json");
      expect(outsideAllowlist(changed, manifest, KIT_INSTALL_FILES)).toEqual(
        [],
      );
    },
    60000,
  );

  it("is idempotent: a second run changes no file", () => {
    makeProject({ express: "^5.0.0" });
    expect(runSetup().status).toBe(0);
    const afterFirst = snapshot(tmp);
    expect(runSetup().status).toBe(0);
    expect(changedFiles(afterFirst, snapshot(tmp))).toEqual([]);
  });

  it("--adopt: flags a write outside the allowlist", () => {
    makeProject({ express: "^5.0.0" });
    runSetup("--adopt");
    const manifest = readJson(".compliance/MANIFEST.json");
    expect(
      outsideAllowlist(
        ["package.json", ".compliance/MANIFEST.json", "src/own.txt"],
        manifest,
      ),
    ).toEqual(["src/own.txt"]);
    expect(outsideAllowlist([".compliance/setup.js"], manifest)).toEqual([
      ".compliance/setup.js",
    ]);
  });
});

describe("P3-2 the committed manifest", () => {
  const committed = JSON.parse(
    fs.readFileSync(path.join(KIT, "MANIFEST.json"), "utf8"),
  );

  it("default mode flags a package.json write", () => {
    makeProject({ express: "^5.0.0" });
    runSetup();
    const manifest = readJson(".compliance/MANIFEST.json");
    expect(outsideAllowlist(["package.json"], manifest)).toEqual([
      "package.json",
    ]);
  });

  it("is exactly what setup generates", () => {
    makeProject({ express: "^5.0.0" });
    expect(runSetup().status).toBe(0);
    expect(read(".compliance/MANIFEST.json")).toBe(
      fs.readFileSync(path.join(KIT, "MANIFEST.json"), "utf8"),
    );
  }, 60000);

  it("lists every kit file outside .compliance/ and nothing else", () => {
    const found = [];
    const walk = (rel) => {
      for (const entry of fs.readdirSync(path.join(REPO, rel), {
        withFileTypes: true,
      })) {
        const child = `${rel}/${entry.name}`;
        if (entry.isDirectory()) {
          if (child !== ".cursor/hooks/state") walk(child);
        } else if (child !== ".cursor/hooks/hooks-config.local.json") {
          found.push(child);
        }
      }
    };
    walk(".cursor");
    walk(".github");
    found.push(".cursorignore");
    expect(committed.files).toEqual(sorted(found));
  });

  it("matches the VERSION file", () => {
    expect(committed.version).toBe(
      fs.readFileSync(path.join(KIT, "VERSION"), "utf8").trim(),
    );
  });
});
