#!/usr/bin/env node
/**
 * Permission and sensitive-access gate.
 * Events: beforeShellExecution, beforeReadFile.
 */
const { spawnSync } = require("child_process");
const path = require("path");
const { isHookEnabled } = require("./lib/hook_toggle");

const LIB = path.join(__dirname, "lib");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function failClosedDeny(script, why) {
  return {
    permission: "deny",
    user_message: `Blocked: ${script} failed (${why}). Failing closed.`,
    agent_message: "A sensitive-access check failed, so this action is denied.",
  };
}

// With failClosed, a crash, non-zero exit or output without a permission is a deny.
function run(script, payload, failClosed = false) {
  const result = spawnSync(process.execPath, [path.join(LIB, script)], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    windowsHide: true,
  });
  let parsed;
  try {
    parsed = JSON.parse(result.stdout || "{}");
  } catch {
    parsed = {};
  }
  if (failClosed && (result.error || result.status !== 0 || !parsed.permission)) {
    return failClosedDeny(script, result.error ? "could not start" : `exit ${result.status}`);
  }
  return parsed;
}

function write(obj) {
  process.stdout.write(JSON.stringify(obj));
}

async function main() {
  if (!isHookEnabled("approval-check")) {
    write({ permission: "allow" });
    return;
  }

  let payload;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    write({
      permission: "deny",
      user_message: "Blocked: hook input was empty or not valid JSON. Failing closed.",
      agent_message: "The hook input could not be read, so this action is denied.",
    });
    return;
  }

  const event = payload.hook_event_name;

  if (event === "beforeReadFile") {
    write(run("deny_sensitive_reads.js", payload, true));
    return;
  }

  const denied = run("deny_sensitive_shell_reads.js", payload, true);
  if (denied.permission === "deny") {
    write(denied);
    return;
  }

  const confirm = run("confirm_shell.js", payload);
  if (confirm.permission === "deny" || confirm.permission === "ask") {
    write(confirm);
    return;
  }

  write(run("compliance_gate.js", payload));
}

if (require.main === module) {
  main();
}
