/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JavaScript test file; return types cannot be annotated */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir or an os.tmpdir() list named by a random conversation id */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */
const { logPath } = require("../../.cursor/hooks/scripts/lib/check_log");
const { decide } = require("../../.cursor/hooks/scripts/framework-guard");

const REPO = path.resolve(__dirname, "../..");
const LIB = path.join(REPO, ".cursor/hooks/scripts/lib");

let kit;
let conv;
let log;

function write(rel, text = "") {
  const file = path.join(kit, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// A fake tool that records where it ran and with which arguments.
const FAKE = "require(\"fs\").appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }) + \"\\n\");";

beforeEach(() => {
  kit = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mr-")));
  conv = `mr-test-${crypto.randomUUID()}`;
  log = path.join(kit, "calls.log");
  // Multi-repo: no package.json at the kit root, two apps below it.
  fs.mkdirSync(path.join(kit, ".cursor"));
  write(".compliance/eslint.config.js");
  write(".compliance/.dependency-cruiser.cjs");
  for (const app of ["api", "ui"]) {
    write(`${app}/package.json`, "{}");
    write(
      `${app}/node_modules/eslint/bin/eslint.js`,
      `${FAKE}process.stdout.write("[]");`,
    );
    write(`${app}/node_modules/.bin/depcruise`, `#!/bin/sh\necho "$PWD $@" >> "${log}"\n`);
    fs.chmodSync(path.join(kit, app, "node_modules/.bin/depcruise"), 0o755);
    write(`${app}/src/a.ts`, "export const a = 1;\n");
  }
});

afterEach(() => {
  fs.rmSync(kit, { recursive: true, force: true });
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (name.includes(conv)) fs.rmSync(path.join(os.tmpdir(), name), { force: true });
  }
  fs.rmSync(logPath(conv), { force: true });
});

/** Seeds a changed-files list, runs a lib script at turn end, returns its reply. */
function stop(script, list, files, { args = [], env = {} } = {}) {
  fs.writeFileSync(path.join(os.tmpdir(), `cursor-${list}-${conv}.txt`), `${files.join("\n")}\n`);
  const result = spawnSync(process.execPath, [path.join(LIB, script), ...args], {
    cwd: kit,
    input: JSON.stringify({
      hook_event_name: "stop",
      status: "completed",
      conversation_id: conv,
    }),
    encoding: "utf8",
    env: { ...process.env, CURSOR_PROJECT_DIR: kit, FAKE_LOG: log, ...env },
  });
  return JSON.parse(result.stdout || "{}");
}

const calls = () =>
  fs.existsSync(log)
    ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l))
    : [];

describe("multi-repo turn-end checks", () => {
  const edits = () => [path.join(kit, "api/src/a.ts"), path.join(kit, "ui/src/a.ts")];

  it("eslint runs once per app, in its own appRoot, with the kit config as an absolute path", () => {
    const reply = stop("quality_check.js", "eslint", edits(), { args: ["--only=eslint"] });
    expect(reply).toEqual({});
    const runs = calls();
    expect(runs.map((r) => r.cwd).sort()).toEqual([path.join(kit, "api"), path.join(kit, "ui")]);
    for (const run of runs) {
      const app = path.basename(run.cwd);
      expect(run.argv.slice(0, 2)).toEqual(["-c", path.join(kit, ".compliance/eslint.config.js")]);
      const given = run.argv.filter((a) => a.endsWith("a.ts"));
      expect(given).toEqual([path.join(kit, app, "src/a.ts")]);
    }
  });

  it("dependency-cruiser runs per app with the kit config and the app's own targets", () => {
    const reply = stop("dependency_graph_check.js", "depcruise", edits());
    expect(reply).toEqual({});
    const lines = fs.readFileSync(log, "utf8").trim().split("\n").sort();
    expect(lines).toEqual([
      `${path.join(kit, "api")} src/a.ts --config ${path.join(kit, ".compliance/.dependency-cruiser.cjs")}`,
      `${path.join(kit, "ui")} src/a.ts --config ${path.join(kit, ".compliance/.dependency-cruiser.cjs")}`,
    ]);
  });

  it("skips workspace-level files and reports outside files as not attributed, not incomplete", () => {
    const outside = path.join(os.tmpdir(), `${conv}-elsewhere.ts`);
    const reply = stop(
      "quality_check.js",
      "eslint",
      [path.join(kit, "api/src/a.ts"), write("README.ts"), outside],
      { args: ["--only=eslint"] },
    );
    expect(reply.incomplete).toBeUndefined();
    expect(reply.note).toBe(`not attributed to any app: ${outside}`);
    expect(calls().map((r) => r.cwd)).toEqual([path.join(kit, "api")]);
    expect(calls()[0].argv.filter((a) => a.endsWith(".ts"))).toEqual([path.join(kit, "api/src/a.ts")]);
  });

  it("reports the apps it could not check when the stop budget is spent", () => {
    const reply = stop("quality_check.js", "eslint", edits(), {
      args: ["--only=eslint"],
      env: { COMPLIANCE_STOP_DEADLINE_MS: String(Date.now() - 1000) },
    });
    expect(reply.incomplete).toBe("stop budget exhausted; apps not checked: api, ui");
    expect(calls()).toEqual([]);
  });
});

describe("framework-guard in a multi-repo workspace", () => {
  it("anchors root markers at the kit root even when the workspace root is one app", () => {
    const payload = (file) => ({
      tool_input: { file_path: file },
      workspace_roots: [path.join(REPO, "some-app")],
    });
    expect(decide(payload(path.join(REPO, ".compliance/eslint.config.js")), {}).permission).toBe("deny");
    expect(decide(payload(path.join(REPO, "some-app/src/tools/x.ts")), {}).permission).toBe("allow");
  });
});
