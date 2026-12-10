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

function unlinkIfExists(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {}
}

async function main() {
  if (!isHookEnabled("session_cleanup")) {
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
  const nudgeStateDir = path.join(STATE_DIR, "dev_time_nudge");
  const dodStateDir = path.join(STATE_DIR, "dod_report");
  const tmpDir = require("os").tmpdir();
  const legacyDodStateDir = path.join(tmpDir, "cursor-compliance");

  unlinkIfExists(path.join(nudgeStateDir, `${conversationId}.json`));
  unlinkIfExists(path.join(dodStateDir, `${conversationId}.json`));
  unlinkIfExists(path.join(dodStateDir, `${conversationId}_activity.json`));
  unlinkIfExists(path.join(legacyDodStateDir, `${conversationId}.json`));
  unlinkIfExists(path.join(tmpDir, `cursor-eslint-${conversationId}.txt`));
  unlinkIfExists(path.join(tmpDir, `cursor-depcruise-${conversationId}.txt`));
  unlinkIfExists(path.join(tmpDir, `cursor-secscan-${conversationId}.txt`));
  unlinkIfExists(path.join(tmpDir, `cursor-framework-${conversationId}.txt`));
  unlinkIfExists(
    path.join(
      tmpDir,
      `cursor-turnend-${String(conversationId).replace(/[^\w-]/g, "_")}.inflight`,
    ),
  );
  unlinkIfExists(
    path.join(
      STATE_DIR,
      "prompts",
      `${String(conversationId).replace(/[^\w-]/g, "_")}.txt`,
    ),
  );

  process.stdout.write(JSON.stringify({}));
}

main();
