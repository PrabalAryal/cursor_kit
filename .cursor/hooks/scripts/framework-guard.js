#!/usr/bin/env node
/**
 * preToolUse: stop the agent from writing compliance-framework files
 * (hooks, permissions, global rules, workflows, CODEOWNERS, scanner configs,
 * hooks-config*.json). A maintainer who really wants to edit them starts
 * Cursor with COMPLIANCE_FRAMEWORK_OK=1.
 *
 * Input that is empty or not valid JSON is denied. A valid payload with no
 * recognisable file path is allowed (it cannot judge what it cannot see);
 * verify once with a real Cursor payload.
 */
const { isHookEnabled } = require("./lib/hook_toggle");
const {
  isProtectedFrameworkPath,
  hasFrameworkApproval,
} = require("./lib/framework_paths");
const path = require("path");
const { resolve: resolveWorkspace } = require("./lib/workspace");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function targetPath(payload) {
  const input = payload.tool_input || payload.input || {};
  return (
    input.file_path ||
    input.path ||
    input.target_file ||
    input.target_notebook ||
    payload.file_path ||
    ""
  );
}

function decide(payload, env) {
  const target = targetPath(payload);
  const roots = Array.isArray(payload.workspace_roots)
    ? payload.workspace_roots
    : [];
  const hinted = roots[0] || payload.cwd || process.cwd();
  // A target inside this kit is anchored at the kit root, even when the
  // workspace root Cursor reports is one app folder; else the hinted root.
  const resolved = target
    ? resolveWorkspace({ filePath: path.resolve(hinted, target) })
    : {};
  const root = resolved.kitRoot || hinted;
  if (!target || !isProtectedFrameworkPath(target, root)) {
    return { permission: "allow" };
  }
  if (hasFrameworkApproval(env, "")) return { permission: "allow" };
  return {
    permission: "deny",
    user_message: `Blocked: ${target} is a compliance-framework file. A maintainer must change it (start Cursor with COMPLIANCE_FRAMEWORK_OK=1) and it needs code-owner review.`,
    agent_message:
      "Do not edit compliance-framework files (.cursor hooks, permissions, global rules, workflows, scanner configs). Tell the user what change you think is needed instead.",
  };
}

async function main() {
  if (!isHookEnabled("framework-guard")) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }
  let payload;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    process.stdout.write(
      JSON.stringify({
        permission: "deny",
        user_message:
          "Blocked: framework-guard input was empty or not valid JSON. Failing closed.",
        agent_message:
          "The tool input could not be read, so this edit is denied.",
      }),
    );
    process.exitCode = 2;
    return;
  }
  const decision = decide(payload, process.env);
  process.stdout.write(JSON.stringify(decision));
  if (decision.permission === "deny") process.exitCode = 2;
}

if (require.main === module) {
  main();
}

module.exports = { decide, targetPath };
