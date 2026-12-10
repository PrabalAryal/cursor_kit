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
  return path.join(STATE_DIR, "dod_report", `${conversationId}.json`);
}

async function main() {
  if (!isHookEnabled("dod_report_enforcer")) {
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
  const status = payload.status || "";
  const loopCount = Number(payload.loop_count || 0);

  if (status !== "completed") {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  const filePath = statePath(conversationId);
  if (!fs.existsSync(filePath)) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  try {
    const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
    fs.unlinkSync(filePath);

    if (state.is_trivial || state.has_report) {
      process.stdout.write(JSON.stringify({}));
      return;
    }

    if (loopCount >= 1) {
      process.stdout.write(JSON.stringify({}));
      return;
    }

    process.stdout.write(JSON.stringify({
      followup_message:
        'Missing the required line from standity-rules.mdc: "Checked: ... Applied: ...". Add it for the previous response.',
    }));
  } catch {
    try { fs.unlinkSync(filePath); } catch {}
    process.stdout.write(JSON.stringify({}));
  }
}

main();
