/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */

const REPO = path.resolve(__dirname, "../..");

let tmp;

function write(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

function git(cwd, args) {
  return spawnSync(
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
    { cwd, encoding: "utf8" },
  );
}

function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const result = git(dir, ["init", "-q", "-b", "main"]);
  expect(result.status).toBe(0);
  return dir;
}

function hooksPathOf(repo) {
  return git(repo, ["config", "--local", "--get", "core.hooksPath"]);
}

function installKit(base) {
  fs.cpSync(
    path.join(REPO, ".compliance/githooks"),
    path.join(base, ".compliance/githooks"),
    { recursive: true },
  );
  fs.copyFileSync(
    path.join(REPO, ".compliance/setup.js"),
    path.join(base, ".compliance/setup.js"),
  );
  fs.symlinkSync(path.join(REPO, ".cursor"), path.join(base, ".cursor"));
}

function runSetup(base, args) {
  return spawnSync(
    process.execPath,
    [path.join(base, ".compliance/setup.js"), ...args],
    { cwd: base, encoding: "utf8" },
  );
}

function runHook(base, repo, name, { env = {}, input = "" } = {}) {
  return spawnSync(
    process.execPath,
    [path.join(base, ".compliance/githooks", name)],
    {
      cwd: repo,
      encoding: "utf8",
      input,
      env: { ...process.env, ...env },
    },
  );
}

const FAKE_VITEST = (mark) =>
  `import { appendFileSync } from "node:fs";\nappendFileSync(process.env.FAKE_LOG, ${JSON.stringify(mark)} + " " + process.cwd() + " " + process.argv.slice(2).join(" ") + "\\n");\n`;

function plantVitest(dir, mark) {
  const file = path.join(dir, "node_modules/vitest/vitest.mjs");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, FAKE_VITEST(mark));
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-mr-")));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("git hooks with the kit in a parent folder", () => {
  it("setup --hooks sets nested repos and pre-commit follows the kit", () => {
    installKit(tmp);
    const repoA = initRepo(path.join(tmp, "repoA"));
    const repoB = initRepo(path.join(tmp, "repoB"));
    initRepo(path.join(tmp, "node_modules/decoy"));
    initRepo(path.join(tmp, "repoA/node_modules/inner"));

    const first = runSetup(tmp, ["--hooks"]);
    expect(first.status).toBe(0);
    const hooksDir = fs.realpathSync(path.join(tmp, ".compliance/githooks"));
    expect(hooksPathOf(repoA).stdout.trim()).toBe(hooksDir);
    expect(hooksPathOf(repoB).stdout.trim()).toBe(hooksDir);
    expect(hooksPathOf(path.join(tmp, "node_modules/decoy")).status).not.toBe(0);
    expect(hooksPathOf(path.join(tmp, "repoA/node_modules/inner")).status).not.toBe(0);
    expect(first.stdout).toContain(`set ${repoA}`);
    expect(first.stdout).toContain(`set ${repoB}`);
    expect(fs.existsSync(path.join(tmp, ".compliance/package.json"))).toBe(false);

    const second = runSetup(tmp, ["--hooks"]);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain(`already set ${repoA}`);
    expect(second.stdout).toContain(`already set ${repoB}`);

    write("repoA/bad.js", `const run = ${"eval"}(userInput);\n`);
    expect(git(repoA, ["add", "bad.js"]).status).toBe(0);
    const blocked = runHook(tmp, repoA, "pre-commit");
    expect(blocked.status).not.toBe(0);

    write("repoB/ok.js", "export const a = 1;\n");
    expect(git(repoB, ["add", "ok.js"]).status).toBe(0);
    const clean = runHook(tmp, repoB, "pre-commit");
    expect(clean.status).toBe(0);
  });

  it("pre-push from a nested repo uses the parent kit", () => {
    installKit(tmp);
    write(".compliance/package.json", "{}\n");
    write(".compliance/vitest.config.js", "module.exports = {};\n");
    plantVitest(path.join(tmp, ".compliance"), "kit");
    const repo = initRepo(path.join(tmp, "repoA"));
    expect(runSetup(tmp, ["--hooks"]).status).toBe(0);
    fs.writeFileSync(path.join(repo, "README.md"), "base\n");
    expect(git(repo, ["add", "README.md"]).status).toBe(0);
    expect(git(repo, ["commit", "-q", "-m", "base"]).status).toBe(0);
    const base = git(repo, ["rev-parse", "HEAD"]).stdout.trim();
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src/a.service.ts"), "export const v = 1;\n");
    expect(git(repo, ["add", "src/a.service.ts"]).status).toBe(0);
    expect(git(repo, ["commit", "-q", "-m", "add source"]).status).toBe(0);
    const head = git(repo, ["rev-parse", "HEAD"]).stdout.trim();
    const log = path.join(tmp, "vitest.log");
    const pushed = runHook(tmp, repo, "pre-push", {
      env: { FAKE_LOG: log },
      input: `refs/heads/main ${head} refs/heads/main ${base}\n`,
    });
    expect(pushed.status).toBe(0);
    const line = fs.readFileSync(log, "utf8");
    expect(line.startsWith(`kit ${repo} `)).toBe(true);
    expect(line).toContain(
      path.join(tmp, ".compliance/vitest.config.js"),
    );
  });

  it("leaves a repo that already has core.hooksPath unchanged", () => {
    installKit(tmp);
    const repo = initRepo(path.join(tmp, "repoA"));
    expect(git(repo, ["config", "--local", "core.hooksPath", "tools/my-hooks"]).status).toBe(0);
    const result = runSetup(tmp, ["--hooks"]);
    expect(result.status).toBe(0);
    expect(hooksPathOf(repo).stdout.trim()).toBe("tools/my-hooks");
    expect(result.stdout).toMatch(/skipped .*core\.hooksPath is "tools\/my-hooks"/);
  });

  it("keeps today's relative hooks path when the base itself is a repo", () => {
    installKit(tmp);
    initRepo(tmp);
    const nested = initRepo(path.join(tmp, "app"));
    const result = runSetup(tmp, ["--no-install"]);
    expect(result.status).toBe(0);
    expect(hooksPathOf(tmp).stdout.trim()).toBe(".compliance/githooks");
    expect(hooksPathOf(nested).stdout.trim()).toBe(
      fs.realpathSync(path.join(tmp, ".compliance/githooks")),
    );
    expect(result.stdout).toContain(`set ${nested}`);
  });
});

describe("git hooks with the kit inside the repo", () => {
  it("uses the repo vitest and a relative config, and a relative hooks path", () => {
    installKit(tmp);
    initRepo(tmp);
    write("package.json", "{}\n");
    write(".compliance/package.json", "{}\n");
    plantVitest(tmp, "app");
    plantVitest(path.join(tmp, ".compliance"), "kit");
    fs.writeFileSync(path.join(tmp, "README.md"), "base\n");
    expect(git(tmp, ["add", "README.md"]).status).toBe(0);
    expect(git(tmp, ["commit", "-q", "-m", "base"]).status).toBe(0);
    const base = git(tmp, ["rev-parse", "HEAD"]).stdout.trim();
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "src/a.service.ts"), "export const v = 1;\n");
    expect(git(tmp, ["add", "src/a.service.ts"]).status).toBe(0);
    expect(git(tmp, ["commit", "-q", "-m", "add source"]).status).toBe(0);
    const head = git(tmp, ["rev-parse", "HEAD"]).stdout.trim();
    const log = path.join(tmp, "vitest.log");
    const pushed = runHook(tmp, tmp, "pre-push", {
      env: { FAKE_LOG: log },
      input: `refs/heads/main ${head} refs/heads/main ${base}\n`,
    });
    expect(pushed.status).toBe(0);
    const line = fs.readFileSync(log, "utf8");
    expect(line.startsWith(`app ${tmp} `)).toBe(true);
    expect(line).toContain("--config .compliance/vitest.config.js");
    expect(line).not.toContain(path.join(tmp, ".compliance/vitest.config.js"));

    const setup = runSetup(tmp, ["--no-install"]);
    expect(setup.status).toBe(0);
    expect(hooksPathOf(tmp).stdout.trim()).toBe(".compliance/githooks");
  });
});
