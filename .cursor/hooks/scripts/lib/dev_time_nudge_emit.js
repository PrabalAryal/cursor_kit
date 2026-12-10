const fs = require("fs");
const path = require("path");
const { isHookEnabled } = require("./hook_toggle");
const { STATE_DIR } = require("./paths");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function statePath(conversationId) {
  const stateDir = path.join(STATE_DIR, "dev_time_nudge");
  const filePath = path.join(stateDir, `${conversationId}.json`);
  return filePath;
}

function popFindings(conversationId) {
  const filePath = statePath(conversationId);
  if (!fs.existsSync(filePath)) return [];

  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    fs.unlinkSync(filePath);
    return Array.isArray(data) ? data.map(String) : [];
  } catch {
    try { fs.unlinkSync(filePath); } catch {}
    return [];
  }
}

async function main() {
  if (!isHookEnabled("dev_time_nudge_emit")) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  const raw = await readStdin();
  let payload = {};
  try {
    payload = JSON.parse(raw || "{}") || {};
  } catch {
    payload = {};
  }

  const conversationId = payload.conversation_id || "unknown";
  const findings = popFindings(conversationId);

  if (!findings.length) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  const context = [
    "Dev-time compliance nudge (non-blocking):",
    ...findings.map((item) => `  - ${item}`),
    "",
    "Consider fixing this now rather than waiting for the pre-commit gate.",
  ].join("\n");

  process.stdout.write(JSON.stringify({ additional_context: context }));
}

main();
