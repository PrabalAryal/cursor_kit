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

function statePath(conversationId) {
  const stateDir = path.join(STATE_DIR, "dod_report");
  fs.mkdirSync(stateDir, { recursive: true });
  return path.join(stateDir, `${conversationId}.json`);
}

async function main() {
  if (!isHookEnabled("dod_report_capture")) {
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
  const text = String(payload.text || "");
  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;

  const activityFile = path.join(
    STATE_DIR,
    "dod_report",
    `${conversationId}_activity.json`,
  );
  const hadEditThisSession = fs.existsSync(activityFile);

  const isTrivial = wordCount < 25 && !hadEditThisSession;

  // Require "Checked:" and "Applied rules:" on the same line, near the end
  // of the response — not just present anywhere in the text.
  const tail = text.slice(-500);
  const hasReport = /checked:[^\n]*applied(?: rules)?:/i.test(tail);

  fs.writeFileSync(
    statePath(conversationId),
    JSON.stringify({
      word_count: wordCount,
      is_trivial: isTrivial,
      has_report: hasReport,
    }),
  );

  process.stdout.write(JSON.stringify({}));
}

main();
