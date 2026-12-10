// Does not format: formatting is enforced by `npm run format:check` in CI.
const fs = require("fs");
const path = require("path");
const { isHookEnabled } = require("./hook_toggle");
const { STATE_DIR } = require("./paths");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function markEditActivity(conversationId) {
  try {
    const stateDir = path.join(STATE_DIR, "dod_report");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(stateDir, `${conversationId}_activity.json`),
      JSON.stringify({ had_edit: true }),
    );
  } catch {
    // Best effort only; the DoD triviality check just falls back to word count.
  }
}

async function main() {
  if (!isHookEnabled("format_after_edit")) {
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

  markEditActivity(payload.conversation_id || "unknown");

  process.stdout.write(JSON.stringify({}));
}

main();
