/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */

const REPO = path.resolve(__dirname, "../..");
let tmp;

function write(rel, text, mode) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, { mode });
}

/** A stand-in tool that prints where it lives and the arguments it got. */
const fakeTool = (label) =>
  `#!/usr/bin/env node\nconsole.log("${label}", JSON.stringify(process.argv.slice(2)));\n`;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-"));
  for (const rel of [
    ".compliance/tools/run.js",
    ".compliance/tools/selftest.js",
    ".cursor/hooks/scripts/lib/tool_bins.js",
  ]) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(tmp, rel));
  }
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const run = (...args) =>
  spawnSync(process.execPath, [".compliance/tools/run.js", ...args], {
    cwd: tmp,
    encoding: "utf8",
    env: { ...process.env, PATH: path.dirname(process.execPath) },
  });

describe("run.js entry point", () => {
  it("prints usage with the check names and exits 2 without arguments", () => {
    const r = run();
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/checks: .*lint .*format:check .*test:coverage/s);
  });

  it("selftest is not applicable without kit tests", () => {
    const r = run("selftest");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/NOT APPLICABLE: no kit tests/);
  });

  it("lint uses the kit install when the project has no eslint, with extra args last", () => {
    write(".compliance/package.json", "{}\n");
    write(".compliance/node_modules/.bin/eslint", fakeTool("kit"), 0o755);
    const r = run("lint", "--max-warnings=0");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^kit \["-c",".compliance\/eslint\.config\.js"/);
    expect(r.stdout).toMatch(/"--max-warnings=0"\]\s*$/);
  });

  it("prefers the project's own tool over the kit install", () => {
    write(".compliance/package.json", "{}\n");
    write(".compliance/node_modules/.bin/vitest", fakeTool("kit"), 0o755);
    write("node_modules/.bin/vitest", fakeTool("app"), 0o755);
    const r = run("test");
    expect(r.stdout).toMatch(
      /^app \["run","--config",".compliance\/vitest\.config\.js","--project","project"\]/,
    );
  });

  it("passes unknown names and `semgrep <args>` through as a tool call", () => {
    write("node_modules/.bin/semgrep", fakeTool("app"), 0o755);
    expect(run("semgrep", "--version").stdout).toMatch(/^app \["--version"\]/);
    expect(run("semgrep").stdout).toMatch(/"--error","--config"/);
  });

  it("reports a missing tool", () => {
    const r = run("depcruise");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/depcruise is not installed/);
  });
});
