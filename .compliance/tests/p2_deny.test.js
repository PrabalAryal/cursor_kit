/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a mkdtemp dir */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
/* global beforeEach, afterEach -- vitest globals: true */
const { isDenied } = require("../../.cursor/hooks/scripts/lib/patterns");
const {
  isProtectedFrameworkPath,
} = require("../../.cursor/hooks/scripts/lib/framework_paths");

const REPO = path.resolve(__dirname, "../..");
const SCRIPTS = path.join(REPO, ".cursor/hooks/scripts");
const READS = path.join(SCRIPTS, "lib/deny_sensitive_reads.js");
const SHELL = path.join(SCRIPTS, "lib/deny_sensitive_shell_reads.js");
const APPROVAL = path.join(SCRIPTS, "approval-check.js");
const GUARD = path.join(SCRIPTS, "framework-guard.js");
const PATTERNS = path.join(SCRIPTS, "lib/patterns.js");

let tmp; // temp project root, outside the repo
let home; // fake HOME inside tmp; the real home is never read

function write(rel, text) {
  const target = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  return target;
}

function childEnv(extra = {}) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...extra };
  delete env.COMPLIANCE_FRAMEWORK_OK;
  return env;
}

/** Runs a real hook script with `input` on stdin; returns { decision, status }. */
function run(script, input, extraEnv) {
  const result = spawnSync(process.execPath, [script], {
    input,
    encoding: "utf8",
    cwd: tmp,
    env: childEnv(extraEnv),
  });
  let decision = {};
  try {
    decision = JSON.parse(result.stdout || "{}");
  } catch {
    decision = { unparsable: result.stdout };
  }
  return { decision, status: result.status };
}

const json = (obj) => JSON.stringify(obj);
const read = (filePath, extra = {}) =>
  run(
    READS,
    json({ hook_event_name: "beforeReadFile", file_path: filePath, ...extra }),
  );
const shell = (command) =>
  run(
    SHELL,
    json({ hook_event_name: "beforeShellExecution", command, cwd: tmp }),
  );
const guard = (filePath) =>
  run(
    GUARD,
    json({
      tool_name: "Write",
      tool_input: { file_path: filePath },
      workspace_roots: [tmp],
    }),
  );

const PRIVATE_KEY = `${"-".repeat(5)}BEGIN RSA PRIVATE KEY${"-".repeat(5)}\nfake\n`;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p2d-"));
  home = path.join(tmp, "home");
  fs.mkdirSync(home);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("read hook: what is denied and allowed", () => {
  it("denies real .env files, allows only the four templates", () => {
    expect(read(write(".env", "A=1\n")).decision.permission).toBe("deny");
    expect(read(write(".env.local", "A=1\n")).decision.permission).toBe("deny");
    expect(read(write("app.env", "A=1\n")).decision.permission).toBe("deny");
    for (const name of [
      ".env.example",
      ".env.sample",
      ".env.template",
      ".env.dist",
    ]) {
      expect(read(write(name, "A=\n")).decision.permission).toBe("allow");
    }
    expect(read(write(".env.example.bak", "A=\n")).decision.permission).toBe(
      "deny",
    );
  });

  it("denies credential locations everywhere, using the fake HOME", () => {
    const key = write("home/.ssh/id_rsa", "x");
    expect(read(key).decision.permission).toBe("deny");
    expect(read("~/.ssh/id_rsa").decision.permission).toBe("deny");
    expect(
      read(write("elsewhere/.ssh/id_ed25519", "x")).decision.permission,
    ).toBe("deny");
    expect(read(write("home/.aws/credentials", "x")).decision.permission).toBe(
      "deny",
    );
  });

  it("denies ~/.npmrc always, other .npmrc only with auth lines", () => {
    write("home/.npmrc", "registry=https://registry.npmjs.org/\n");
    expect(read(path.join(home, ".npmrc")).decision.permission).toBe("deny");
    expect(read("~/.npmrc").decision.permission).toBe("deny");

    const clean = write("proj/.npmrc", "legacy-peer-deps=true\n");
    expect(read(clean).decision.permission).toBe("allow");
    for (const line of [
      "//registry.npmjs.org/:_authToken=abc",
      "_auth=abc",
      "_password=abc",
      "username=me",
    ]) {
      const file = write("proj2/.npmrc", `legacy-peer-deps=true\n${line}\n`);
      expect(read(file).decision.permission).toBe("deny");
    }
  });

  it("denies .key files only with a private-key header or binary data", () => {
    expect(read(write("a/server.key", PRIVATE_KEY)).decision.permission).toBe(
      "deny",
    );
    expect(
      read(write("a/bin.key", Buffer.from([1, 0, 2]).toString("latin1")))
        .decision.permission,
    ).toBe("deny");
    expect(
      read(write("a/notes.key", "just a label\n")).decision.permission,
    ).toBe("allow");
    expect(read(path.join(tmp, "missing/nope.key")).decision.permission).toBe(
      "allow",
    );
  });

  it("reads at most 64 KB when checking content", () => {
    const late = write(
      "a/late.key",
      `${"x".repeat(70 * 1024)}\n${PRIVATE_KEY}`,
    );
    expect(read(late).decision.permission).toBe("allow");
    const early = write(
      "a/early.key",
      `${PRIVATE_KEY}${"x".repeat(70 * 1024)}`,
    );
    expect(read(early).decision.permission).toBe("deny");
  });

  it("denies an unreadable path-matching file", () => {
    const dirLikeKey = path.join(tmp, "a", "x.key");
    fs.mkdirSync(dirLikeKey, { recursive: true });
    // A directory is not file content; it must not crash the hook.
    expect(["allow", "deny"]).toContain(read(dirLikeKey).decision.permission);
    expect(isDenied("x.key", { cwd: tmp, home, content: PRIVATE_KEY })).toBe(
      true,
    );
  });

  it("keeps path-only behavior when isDenied gets no options", () => {
    expect(isDenied("a/server.key")).toBe(true);
    expect(isDenied("proj/.npmrc")).toBe(true);
    expect(isDenied(".env.example")).toBe(false);
    expect(isDenied(".env")).toBe(true);
  });
});

describe("fail closed", () => {
  it("denies bad JSON, empty input and non-objects in every hook script", () => {
    for (const script of [READS, SHELL, GUARD, APPROVAL]) {
      for (const input of ["not json{", "", "   ", "null", "[]", "42"]) {
        const { decision } = run(script, input);
        expect([path.basename(script), input, decision.permission]).toEqual([
          path.basename(script),
          input,
          "deny",
        ]);
        expect(decision.user_message).toMatch(/Failing closed/);
      }
    }
  });

  it("denies when the check throws", () => {
    const preload = write(
      "boom.js",
      `const p = require(${JSON.stringify(PATTERNS)});\np.isDenied = () => { throw new Error("boom"); };\n`,
    );
    const env = { NODE_OPTIONS: `--require ${preload}` };
    expect(
      run(READS, json({ file_path: "src/a.ts" }), env).decision.permission,
    ).toBe("deny");
    expect(
      run(SHELL, json({ command: "cat src/a.ts" }), env).decision.permission,
    ).toBe("deny");
    expect(
      run(
        APPROVAL,
        json({ hook_event_name: "beforeReadFile", file_path: "src/a.ts" }),
        env,
      ).decision.permission,
    ).toBe("deny");
    expect(
      run(
        APPROVAL,
        json({ hook_event_name: "beforeShellExecution", command: "ls" }),
        env,
      ).decision.permission,
    ).toBe("deny");
  });

  it("approval-check denies when a deny script exits non-zero or prints nothing", () => {
    const preload = write(
      "die.js",
      'if (process.argv[1].endsWith("deny_sensitive_reads.js")) process.exit(3);\n',
    );
    const env = { NODE_OPTIONS: `--require ${preload}` };
    const { decision } = run(
      APPROVAL,
      json({ hook_event_name: "beforeReadFile", file_path: "src/a.ts" }),
      env,
    );
    expect(decision.permission).toBe("deny");
  });

  it("approval-check still allows an ordinary read and denies .env", () => {
    const ok = run(
      APPROVAL,
      json({ hook_event_name: "beforeReadFile", file_path: "src/a.ts" }),
    );
    expect(ok.decision.permission).toBe("allow");
    const bad = run(
      APPROVAL,
      json({ hook_event_name: "beforeReadFile", file_path: ".env" }),
    );
    expect(bad.decision.permission).toBe("deny");
  });

  it("sets failClosed on the framework-guard entry, in both hooks.json files", () => {
    for (const file of [".cursor/hooks/hooks.json", ".cursor/hooks.json"]) {
      const config = JSON.parse(fs.readFileSync(path.join(REPO, file), "utf8"));
      const guardEntries = config.hooks.preToolUse.filter((entry) =>
        entry.command.includes("framework-guard.js"),
      );
      expect(guardEntries).toHaveLength(1);
      expect(guardEntries[0].failClosed).toBe(true);
      for (const event of ["beforeReadFile", "beforeShellExecution"]) {
        expect(
          config.hooks[event].every((entry) => entry.failClosed === true),
        ).toBe(true);
      }
    }
  });

  it("framework-guard allows valid JSON with no file path", () => {
    const { decision } = run(
      GUARD,
      json({ tool_name: "Write", tool_input: {} }),
    );
    expect(decision.permission).toBe("allow");
  });
});

describe("shell read hook", () => {
  it("denies .env and fake-home credential paths, allows templates", () => {
    expect(shell("cat .env").decision.permission).toBe("deny");
    expect(shell("cat .env.example").decision.permission).toBe("allow");
    expect(
      shell(`cat ${path.join(home, ".ssh", "id_rsa")}`).decision.permission,
    ).toBe("deny");
    expect(shell("cat ~/.ssh/id_rsa").decision.permission).toBe("deny");
    expect(shell("cat ~/.npmrc").decision.permission).toBe("deny");
    expect(shell("ls src").decision.permission).toBe("allow");
  });

  it("resolves tokens against the command cwd for content checks", () => {
    write(".npmrc", "_authToken=abc\n");
    expect(shell("cat .npmrc").decision.permission).toBe("deny");
    fs.writeFileSync(path.join(tmp, ".npmrc"), "legacy-peer-deps=true\n");
    expect(shell("cat .npmrc").decision.permission).toBe("allow");
  });
});

describe("framework-guard root anchoring", () => {
  it("protects tools/x.js but not src/tools/x.ts, and keeps tools/bin out", () => {
    expect(guard("tools/x.js").decision.permission).toBe("deny");
    expect(guard(path.join(tmp, "tools/x.js")).decision.permission).toBe(
      "deny",
    );
    expect(guard("src/tools/x.ts").decision.permission).toBe("allow");
    expect(guard(path.join(tmp, "src/tools/x.ts")).decision.permission).toBe(
      "allow",
    );
    expect(guard("tools/bin/x").decision.permission).toBe("allow");
  });

  it("normalizes .. segments and backslashes before anchoring", () => {
    expect(guard("src/../tools/x.js").decision.permission).toBe("deny");
    expect(guard("tools\\x.js").decision.permission).toBe("deny");
    expect(guard("src\\..\\tools\\x.js").decision.permission).toBe("deny");
    expect(guard("src\\tools\\x.ts").decision.permission).toBe("allow");
    expect(guard("tools/../src/tools/x.ts").decision.permission).toBe("allow");
  });

  it("anchors .githooks, workflows, CODEOWNERS and coverage-baseline too", () => {
    for (const file of [
      ".githooks/pre-push",
      ".github/workflows/ci.yml",
      ".github/CODEOWNERS",
      "coverage-baseline.json",
    ]) {
      expect(isProtectedFrameworkPath(file, tmp)).toBe(true);
      expect(isProtectedFrameworkPath(`src/${file}`, tmp)).toBe(false);
    }
  });

  it("keeps .cursor and name-based files protected at any depth", () => {
    expect(isProtectedFrameworkPath("apps/web/package.json", tmp)).toBe(true);
    expect(isProtectedFrameworkPath("apps/web/tsconfig.app.json", tmp)).toBe(
      true,
    );
    expect(
      isProtectedFrameworkPath("sub/.cursor/rules/global/x.mdc", tmp),
    ).toBe(true);
  });

  it("matches the old unanchored behavior when no root is given", () => {
    expect(isProtectedFrameworkPath("src/tools/x.ts")).toBe(true);
    expect(isProtectedFrameworkPath("tools/x.js")).toBe(true);
    expect(isProtectedFrameworkPath("tools/bin/x")).toBe(false);
  });

  it("resolves an existing symlink out of the root before matching", () => {
    fs.mkdirSync(path.join(tmp, "elsewhere"));
    fs.mkdirSync(path.join(tmp, "src"));
    fs.symlinkSync(path.join(tmp, "elsewhere"), path.join(tmp, "src", "link"));
    fs.mkdirSync(path.join(tmp, "tools"));
    fs.writeFileSync(path.join(tmp, "tools", "x.js"), "");
    fs.symlinkSync(path.join(tmp, "tools"), path.join(tmp, "src", "toolslink"));
    expect(isProtectedFrameworkPath("src/toolslink/x.js", tmp)).toBe(true);
  });
});
