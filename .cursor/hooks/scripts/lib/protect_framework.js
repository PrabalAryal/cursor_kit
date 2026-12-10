/**
 * In-repo protection for global rules, hooks, and permissions.
 * Collects protected-path edits on afterFileEdit and, on stop, tells the
 * agent to confirm with the user before treating those edits as done.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { isHookEnabled } = require("./hook_toggle");
const { isProtectedFrameworkPath } = require("./framework_paths");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function reply(payload) {
  process.stdout.write(JSON.stringify(payload));
}

function listPath(conversationId) {
  return path.join(
    os.tmpdir(),
    `cursor-framework-${conversationId || "default"}.txt`,
  );
}

async function main() {
  if (!isHookEnabled("protect_framework")) {
    reply({});
    return;
  }

  let input = {};
  try {
    input = JSON.parse((await readStdin()) || "{}");
  } catch {
    reply({});
    return;
  }

  const file = listPath(input.conversation_id);

  if (input.hook_event_name === "afterFileEdit") {
    const filePath = input.file_path || "";
    if (filePath && isProtectedFrameworkPath(filePath)) {
      fs.appendFileSync(file, `${filePath}\n`);
    }
    reply({});
    return;
  }

  if (
    input.hook_event_name !== "stop" ||
    input.status !== "completed" ||
    !fs.existsSync(file)
  ) {
    reply({});
    return;
  }

  const files = [
    ...new Set(fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean)),
  ];
  if (files.length === 0) {
    reply({});
    return;
  }

  reply({
    followup_message:
      "You edited compliance-framework files (global rules, hooks, or permissions):\n" +
      files.map((f) => `- ${f}`).join("\n") +
      "\n\nConfirm with the user that this change is authorized. Do not treat the task as done until they approve. For git commit, set COMPLIANCE_FRAMEWORK_OK=1 or add `Framework-Edit: approved` to the message.",
  });
}

if (require.main === module) {
  main();
}

module.exports = { main };
