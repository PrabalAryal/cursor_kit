/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir or an os.tmpdir() list named by a random conversation id */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */
const {
  runStop,
  resolveBudget,
  TURN_END_CHECKS,
} = require("../../.cursor/hooks/scripts/compliance-check");
const {
  nodeSupportsVitest,
  tsBuildInfoPath,
} = require("../../.cursor/hooks/scripts/lib/quality_check");
const { logPath } = require("../../.cursor/hooks/scripts/lib/check_log");
const { STATE_DIR } = require("../../.cursor/hooks/scripts/lib/paths");

const REPO = path.resolve(__dirname, "../..");
const SCRIPTS = path.join(REPO, ".cursor/hooks/scripts");
const LIB = path.join(SCRIPTS, "lib");

let tmp;
let conv;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p1a-"));
  conv = `p1a-test-${crypto.randomUUID()}`;
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (name.includes(conv)) {
      fs.rmSync(path.join(os.tmpdir(), name), { force: true });
    }
  }
  fs.rmSync(logPath(conv), { force: true });
  for (const dir of ["dod_report", "compliance_reports"]) {
    const full = path.join(STATE_DIR, dir);
    if (!fs.existsSync(full)) continue;
    for (const name of fs.readdirSync(full)) {
      if (name.includes(conv))
        fs.rmSync(path.join(full, name), { force: true });
    }
  }
});

const listFile = (list) => path.join(os.tmpdir(), `cursor-${list}-${conv}.txt`);

/** Writes tmp/<rel> and returns its absolute path. */
function writeTmp(rel, text, mode) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  if (mode) fs.chmodSync(target, mode);
  return target;
}

/** A fake check script: `body` runs after stdin is read, with `reply(obj)`. */
function fakeCheck(name, body) {
  return writeTmp(
    `${name}.js`,
    `const reply = (o) => process.stdout.write(JSON.stringify(o));
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => { ${body} });
`,
  );
}

function stop(checks, { loopCount = 0, budgetMs = 20000, isEnabled } = {}) {
  return runStop(
    {
      hook_event_name: "stop",
      status: "completed",
      conversation_id: conv,
      loop_count: loopCount,
    },
    { checks, budgetMs, reportReserveMs: 0, report: false, isEnabled },
  );
}

function runScript(script, payload, { args = [], env = {} } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: tmp,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, CURSOR_PROJECT_DIR: tmp, ...env },
  });
  return JSON.parse(result.stdout || "{}");
}

const stopPayload = () => ({
  hook_event_name: "stop",
  status: "completed",
  conversation_id: conv,
  loop_count: 0,
});

describe("per-edit tier", () => {
  it("format_after_edit no longer runs prettier", () => {
    const marker = path.join(tmp, "prettier-ran");
    writeTmp(
      "node_modules/.bin/prettier",
      `#!/bin/sh\necho ran > "${marker}"\n`,
      0o755,
    );
    const file = writeTmp("src/a.ts", "export const a=1\n");
    runScript(path.join(LIB, "format_after_edit.js"), {
      hook_event_name: "afterFileEdit",
      conversation_id: conv,
      file_path: file,
    });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("records the edited file in every changed-files list, under 2 seconds", () => {
    const file = writeTmp("src/a.ts", "export const a = 1;\n");
    const started = Date.now();
    const reply = runScript(path.join(SCRIPTS, "compliance-check.js"), {
      hook_event_name: "afterFileEdit",
      conversation_id: conv,
      file_path: file,
      edits: [{ old_string: "", new_string: "export const a = 1;\n" }],
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(reply).toEqual({});
    for (const list of ["eslint", "depcruise", "secscan"]) {
      expect(fs.readFileSync(listFile(list), "utf8")).toBe(`${file}\n`);
    }
  });
});

describe("turn-end orchestrator", () => {
  it("runs checks in parallel", async () => {
    const sleep = "setTimeout(() => reply({}), 1000);";
    const checks = [
      { name: "a", script: fakeCheck("a", sleep) },
      { name: "b", script: fakeCheck("b", sleep) },
    ];
    const started = Date.now();
    expect(await stop(checks)).toEqual({});
    expect(Date.now() - started).toBeLessThan(1900);
  });

  it("a check over budget is reported as incomplete, its list kept, its process tree killed", async () => {
    const pidFile = path.join(tmp, "grandchild.pid");
    const slow = fakeCheck(
      "slow",
      `const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setTimeout(() => reply({}), 30000);`,
    );
    fs.writeFileSync(listFile("eslint"), "src/a.ts\n");
    const started = Date.now();
    const reply = await stop([{ name: "slow", script: slow, list: "eslint" }], {
      budgetMs: 1500,
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(reply.followup_message).toMatch(/INCOMPLETE/);
    expect(reply.followup_message).toMatch(/NOT a pass/);
    expect(reply.followup_message).toMatch(
      /- slow \(\d+\.\ds\): TIMEOUT at \d+\.\ds/,
    );
    expect(fs.readFileSync(listFile("eslint"), "utf8")).toBe("src/a.ts\n");

    await new Promise((resolve) => setTimeout(resolve, 200));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("removes a list once its checks finish", async () => {
    fs.writeFileSync(listFile("eslint"), "src/a.ts\n");
    const ok = fakeCheck("ok", "reply({});");
    await stop([{ name: "ok", script: ok, list: "eslint" }]);
    expect(fs.existsSync(listFile("eslint"))).toBe(false);
  });

  it("keeps lines appended to a list while checks run", async () => {
    fs.writeFileSync(listFile("eslint"), "src/a.ts\n");
    const appender = fakeCheck(
      "appender",
      `require("fs").appendFileSync(${JSON.stringify(listFile("eslint"))}, "src/b.ts\\n"); reply({});`,
    );
    await stop([{ name: "appender", script: appender, list: "eslint" }]);
    expect(fs.readFileSync(listFile("eslint"), "utf8")).toBe("src/b.ts\n");
  });

  it("a crashed check is incomplete, not a pass", async () => {
    const crash = fakeCheck("crash", "process.exit(3);");
    const reply = await stop([{ name: "crash", script: crash }]);
    expect(reply.followup_message).toMatch(
      /- crash \(\d+\.\ds\): check crashed/,
    );
  });

  it("reports failures with per-check durations alongside passes", async () => {
    const fail = fakeCheck(
      "fail",
      'reply({ followup_message: "lint broke" });',
    );
    const ok = fakeCheck("ok", "reply({});");
    const reply = await stop([
      { name: "fail", script: fail },
      { name: "ok", script: ok },
    ]);
    expect(reply.followup_message).toMatch(
      /FAIL fail \(\d+\.\ds\):\nlint broke/,
    );
    expect(reply.followup_message).toMatch(
      /Finished without findings[^\n]*\n- ok \(\d+\.\ds\)/,
    );
  });

  it("incomplete-only results produce a followup only on the first loop", async () => {
    const missing = fakeCheck(
      "missing",
      'reply({ incomplete: "tool missing" });',
    );
    const checks = [{ name: "missing", script: missing }];
    const first = await stop(checks, { loopCount: 0 });
    expect(first.followup_message).toMatch(
      /- missing \(\d+\.\ds\): tool missing/,
    );
    expect(await stop(checks, { loopCount: 1 })).toEqual({});
  });

  it("failures still produce a followup on later loops", async () => {
    const fail = fakeCheck(
      "fail",
      'reply({ followup_message: "still broken" });',
    );
    const reply = await stop([{ name: "fail", script: fail }], {
      loopCount: 1,
    });
    expect(reply.followup_message).toMatch(/still broken/);
  });

  it("reports a previous run that was killed before finishing", async () => {
    const marker = path.join(os.tmpdir(), `cursor-turnend-${conv}.inflight`);
    fs.writeFileSync(marker, "{}");
    const ok = fakeCheck("ok", "reply({});");
    const reply = await stop([{ name: "ok", script: ok }]);
    expect(reply.followup_message).toMatch(/killed before finishing/);
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe("resolveBudget", () => {
  const budget = (env, config, hookTimeoutS = null) =>
    resolveBudget({ env, config, hookTimeoutS });

  it.each([
    [{}, {}, 30000],
    [{}, { budgets: { stop_ms: 20000 } }, 20000],
    [
      { COMPLIANCE_STOP_BUDGET_MS: "25000" },
      { budgets: { stop_ms: 20000 } },
      25000,
    ],
    [
      { COMPLIANCE_STOP_BUDGET_MS: "abc" },
      { budgets: { stop_ms: 20000 } },
      20000,
    ],
    [{}, { budgets: { stop_ms: 1000 } }, 15000],
    [{ COMPLIANCE_STOP_BUDGET_MS: "1000" }, {}, 15000],
  ])("env %j, config %j -> %i ms", (env, config, expected) => {
    expect(budget(env, config)).toEqual({ ms: expected, notes: [] });
  });

  it("caps at the stop hook timeout minus 10s", () => {
    expect(budget({ COMPLIANCE_STOP_BUDGET_MS: "60000" }, {}, 45)).toEqual({
      ms: 35000,
      notes: [],
    });
  });

  it("cap wins over the minimum, with a visible note", () => {
    const result = budget({}, {}, 20);
    expect(result.ms).toBe(10000);
    expect(result.notes[0]).toMatch(/below the 15000 ms minimum/);
  });

  it("uses the tracked hooks-config.json and the synced stop timeout", () => {
    expect(resolveBudget({ env: {} })).toEqual({ ms: 30000, notes: [] });
  });
});

describe("quality_check: missing tools are incomplete", () => {
  const QUALITY = path.join(LIB, "quality_check.js");

  function quality(only) {
    return runScript(QUALITY, stopPayload(), { args: [`--only=${only}`] });
  }

  beforeEach(() => {
    const file = writeTmp("src/a.ts", "export const a = 1;\n");
    fs.writeFileSync(listFile("eslint"), `${file}\n`);
  });

  it.each([
    ["eslint", /eslint is not installed/],
    ["tsc", /typescript is not installed/],
    ["vitest", /vitest is not installed|Vitest 4 needs Node/],
  ])("%s without node_modules", (only, expected) => {
    expect(quality(only).incomplete).toMatch(expected);
  });

  it("does not delete the changed-files list", () => {
    quality("eslint");
    expect(fs.existsSync(listFile("eslint"))).toBe(true);
  });

  it("tsc with no tsconfig.json in the project", () => {
    fs.symlinkSync(
      path.join(REPO, "node_modules"),
      path.join(tmp, "node_modules"),
    );
    expect(quality("tsc").incomplete).toMatch(/no tsconfig\.json/);
  });

  it("tsc with a solution-style tsconfig.json", () => {
    fs.symlinkSync(
      path.join(REPO, "node_modules"),
      path.join(tmp, "node_modules"),
    );
    writeTmp(
      "tsconfig.json",
      JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.lib.json" }],
      }),
    );
    expect(quality("tsc").incomplete).toMatch(/solution-style/);
  });

  it("vitest that fails to start", () => {
    writeTmp(
      "node_modules/vitest/vitest.mjs",
      'process.stderr.write("Startup Error\\nSyntaxError: no styleText\\n"); process.exit(1);\n',
    );
    expect(quality("vitest").incomplete).toMatch(/vitest failed to start/);
  });

  it.each([
    ["18.18.0", false],
    ["20.11.9", false],
    ["20.12.0", true],
    ["v22.13.1", true],
    ["", false],
  ])("nodeSupportsVitest(%j) -> %s", (version, expected) => {
    expect(nodeSupportsVitest(version)).toBe(expected);
  });
});

describe("quality_check: tsc --incremental", () => {
  it("reports a real type error and writes its build info", () => {
    fs.symlinkSync(
      path.join(REPO, "node_modules"),
      path.join(tmp, "node_modules"),
    );
    const config = writeTmp(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "bundler",
          types: [],
        },
        include: ["src"],
      }),
    );
    const file = writeTmp("src/a.ts", 'export const a: number = "x";\n');
    fs.writeFileSync(listFile("eslint"), `${file}\n`);
    const buildInfo = tsBuildInfoPath(tmp, config);
    try {
      const reply = runScript(
        path.join(LIB, "quality_check.js"),
        stopPayload(),
        {
          args: ["--only=tsc"],
        },
      );
      expect(reply.followup_message).toMatch(/TypeScript check failed/);
      expect(reply.followup_message).toMatch(/TS2322/);
      expect(fs.existsSync(buildInfo)).toBe(true);
    } finally {
      fs.rmSync(buildInfo, { force: true });
      if (fs.readdirSync(path.dirname(buildInfo)).length === 0) {
        fs.rmdirSync(path.dirname(buildInfo));
      }
    }
  });
});

describe("other turn-end checks: missing tools are incomplete", () => {
  beforeEach(() => {
    writeTmp("src/a.ts", "export const a = 1;\n");
  });

  it("gitleaks not installed", () => {
    fs.writeFileSync(listFile("secscan"), `${path.join(tmp, "src/a.ts")}\n`);
    const reply = runScript(path.join(LIB, "security_scan.js"), stopPayload(), {
      args: ["--only=gitleaks"],
      env: { PATH: path.dirname(process.execPath) },
    });
    expect(reply.incomplete).toMatch(/gitleaks is not installed/);
  });

  it("dependency-cruiser not installed", () => {
    fs.writeFileSync(listFile("depcruise"), `${path.join(tmp, "src/a.ts")}\n`);
    const reply = runScript(
      path.join(LIB, "dependency_graph_check.js"),
      stopPayload(),
    );
    expect(reply.incomplete).toMatch(/dependency-cruiser is not installed/);
  });

  it("dependency-cruiser uses the kit install when the project has none", () => {
    const kitDirName = fs.existsSync(path.join(REPO, ".compliance"))
      ? ".compliance"
      : "compliance";
    const marker = path.join(tmp, "depcruise-ran");
    writeTmp(
      `${kitDirName}/node_modules/.bin/depcruise`,
      `#!/usr/bin/env node\nrequire("fs").writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)));\n`,
      0o755,
    );
    writeTmp(`${kitDirName}/package.json`, "{}\n");
    writeTmp(`${kitDirName}/.dependency-cruiser.cjs`, "module.exports = {};\n");
    fs.writeFileSync(listFile("depcruise"), `${path.join(tmp, "src/a.ts")}\n`);
    const reply = runScript(
      path.join(LIB, "dependency_graph_check.js"),
      stopPayload(),
    );
    expect(reply.incomplete).toBeUndefined();
    expect(reply.followup_message).toBeUndefined();
    expect(reply.note).toBe(
      `dependency-cruiser: kit install (${kitDirName}/node_modules)`,
    );
    expect(JSON.parse(fs.readFileSync(marker, "utf8"))).toEqual([
      "src/a.ts",
      "--config",
      path.join(tmp, kitDirName, ".dependency-cruiser.cjs"),
    ]);
  });

  it("protect_framework reports and leaves its list for the orchestrator", () => {
    fs.writeFileSync(listFile("framework"), ".cursor/hooks/hooks.json\n");
    const reply = runScript(
      path.join(LIB, "protect_framework.js"),
      stopPayload(),
    );
    expect(reply.followup_message).toMatch(/compliance-framework files/);
    expect(fs.existsSync(listFile("framework"))).toBe(true);
  });
});

describe("orchestrator crash is never a silent pass", () => {
  const marker = () =>
    path.join(os.tmpdir(), `cursor-turnend-${conv}.inflight`);

  it("a throw becomes an INCOMPLETE followup and the marker is removed", async () => {
    const reply = await stop("not-an-array");
    expect(reply.followup_message).toMatch(
      /^INCOMPLETE — turn-end orchestrator crashed: .+, NOT a pass/,
    );
    expect(fs.existsSync(marker())).toBe(false);
  });

  it("is reported at loop_count >= 1 too", async () => {
    const reply = await stop("not-an-array", { loopCount: 1 });
    expect(reply.followup_message).toMatch(/orchestrator crashed/);
  });

  it("a non-completed stop is still an empty reply", async () => {
    const reply = await runStop(
      { hook_event_name: "stop", status: "aborted", conversation_id: conv },
      { checks: "not-an-array" },
    );
    expect(reply).toEqual({});
  });
});

describe("unknown --only is an error, never {}", () => {
  const cases = [
    ["quality_check.js", ["--only=bogus"]],
    ["quality_check.js", ["--only="]],
    ["quality_check.js", ["--only"]],
    ["security_scan.js", ["--only=bogus"]],
    ["security_scan.js", ["--only="]],
    ["security_scan.js", ["--only"]],
    ["dependency_graph_check.js", ["--only=eslint"]],
    ["dependency_graph_check.js", ["--only"]],
  ];

  it.each(cases)("%s %j exits 2 with an incomplete result", (script, args) => {
    const result = spawnSync(
      process.execPath,
      [path.join(LIB, script), ...args],
      {
        cwd: tmp,
        input: JSON.stringify(stopPayload()),
        encoding: "utf8",
      },
    );
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout).incomplete).toMatch(
      /unknown --only value/,
    );
    expect(result.stderr).toMatch(/unknown --only value/);
  });

  it("the orchestrator reports it as an incomplete check", async () => {
    const reply = await stop([
      {
        name: "typo",
        script: path.join(LIB, "quality_check.js"),
        args: ["--only=bogus"],
      },
    ]);
    expect(reply.followup_message).toMatch(
      /- typo \(\d+\.\ds\): check crashed: unknown --only value "bogus"/,
    );
  });

  it("valid values are still accepted", () => {
    const file = writeTmp("src/a.ts", "export const a = 1;\n");
    fs.writeFileSync(listFile("eslint"), `${file}\n`);
    expect(
      runScript(path.join(LIB, "quality_check.js"), stopPayload(), {
        args: ["--only=eslint"],
      }).incomplete,
    ).toMatch(/eslint is not installed/);
  });
});

describe("disabled checks are reported as skipped (disabled)", () => {
  const hookConfig = JSON.parse(
    fs.readFileSync(path.join(SCRIPTS, "../hooks-config.json"), "utf8"),
  );

  it("every turn-end script has a switch in hooks-config.json", () => {
    for (const check of TURN_END_CHECKS) {
      expect(Object.keys(hookConfig.hooks)).toContain(
        path.basename(check.script, ".js"),
      );
    }
  });

  it("a disabled check is not started and is listed as skipped (disabled)", async () => {
    const ranFile = path.join(tmp, "disabled-ran");
    const disabled = fakeCheck(
      "off",
      `require("fs").writeFileSync(${JSON.stringify(ranFile)}, "x"); reply({});`,
    );
    const ok = fakeCheck("ok", "reply({});");
    const missing = fakeCheck(
      "missing",
      'reply({ incomplete: "tool missing" });',
    );
    const reply = await stop(
      [
        { name: "off", script: disabled },
        { name: "ok", script: ok },
        { name: "missing", script: missing },
      ],
      { isEnabled: (name) => name !== "off" },
    );
    expect(fs.existsSync(ranFile)).toBe(false);
    const text = reply.followup_message;
    expect(text).toMatch(/\n- off: skipped \(disabled\)/);
    const finished = text.split("Finished without findings")[1];
    expect(finished).toMatch(/- ok /);
    expect(finished).not.toMatch(/off/);
  });

  it("disabled alone is not a failure and sends no followup", async () => {
    const ok = fakeCheck("ok", "reply({});");
    const reply = await stop([{ name: "off", script: ok }], {
      isEnabled: () => false,
    });
    expect(reply).toEqual({});
  });

  it("a check that disables itself from inside is not reported as finished", async () => {
    const tool = fakeCheck("tool", 'reply({ skipped: "eslint disabled" });');
    const missing = fakeCheck("missing", 'reply({ incomplete: "x" });');
    const reply = await stop([
      { name: "tool", script: tool },
      { name: "missing", script: missing },
    ]);
    expect(reply.followup_message).toMatch(/- tool: skipped \(disabled\)/);
  });
});

describe("the INCOMPLETE section cannot be truncated away", () => {
  const huge = (n) => `"y".repeat(${n})`;

  it("keeps every INCOMPLETE entry when many failures are huge", async () => {
    const checks = [];
    for (let i = 0; i < 6; i++) {
      checks.push({
        name: `fail${i}`,
        script: fakeCheck(
          `fail${i}`,
          `reply({ followup_message: ${huge(60000)} });`,
        ),
      });
    }
    for (let i = 0; i < 3; i++) {
      checks.push({
        name: `inc${i}`,
        script: fakeCheck(`inc${i}`, `reply({ incomplete: ${huge(5000)} });`),
      });
    }
    const text = (await stop(checks)).followup_message;
    expect(text.length).toBeLessThanOrEqual(12000);
    for (let i = 0; i < 3; i++) {
      const line = text.split("\n").find((l) => l.startsWith(`- inc${i} (`));
      expect(line).toMatch(/\): y+…\[truncated\]$/);
    }
    expect(text).toMatch(
      /INCOMPLETE — these checks did not finish and are NOT a pass/,
    );
    for (let i = 0; i < 6; i++) expect(text).toContain(`FAIL fail${i} (`);
  });

  it("caps each failure detail at 2000 characters", async () => {
    const big = fakeCheck(
      "big",
      `reply({ followup_message: ${huge(50000)} });`,
    );
    const text = (await stop([{ name: "big", script: big }])).followup_message;
    const detail = text.split("FAIL big ")[1].split("\n\n")[0];
    expect(detail.length).toBeLessThanOrEqual(2000 + 20);
    expect(detail).toMatch(/…\[truncated\]$/);
  });

  it("worst case: nine huge failures still fit and name every check", async () => {
    const checks = [];
    for (let i = 0; i < 9; i++) {
      checks.push({
        name: `f${i}`,
        script: fakeCheck(
          `f${i}`,
          `reply({ followup_message: ${huge(60000)} });`,
        ),
      });
    }
    const missing = fakeCheck("m", `reply({ incomplete: ${huge(5000)} });`);
    checks.push({ name: "inc", script: missing });
    const text = (await stop(checks)).followup_message;
    expect(text.length).toBeLessThanOrEqual(12000);
    expect(text).toMatch(/- inc \(\d+\.\ds\): y+…\[truncated\]/);
    expect(text).toMatch(/NOT a pass/);
  });
});
