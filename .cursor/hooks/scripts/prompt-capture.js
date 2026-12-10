#!/usr/bin/env node
/**
 * beforeSubmitPrompt: remember what the user asked this turn so confirm_shell
 * can tell "the user asked me to push" from "the agent decided to push".
 * Stored per conversation, overwritten every turn, removed at sessionEnd.
 * Never blocks the prompt.
 */
const fs = require("fs");
const path = require("path");
const { isHookEnabled } = require("./lib/hook_toggle");
const { STATE_DIR } = require("./lib/paths");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

async function main() {
  const proceed = JSON.stringify({ continue: true });
  if (!isHookEnabled("prompt-capture")) {
    process.stdout.write(proceed);
    return;
  }
  try {
    const payload = JSON.parse((await readStdin()) || "{}") || {};
    const id = String(payload.conversation_id || "").replace(/[^\w-]/g, "_");
    if (id && payload.prompt) {
      const dir = path.join(STATE_DIR, "prompts");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${id}.txt`),
        String(payload.prompt).slice(0, 4000),
      );
    }
  } catch {
    // Capture is best-effort; confirm_shell simply asks when nothing is stored.
  }
  process.stdout.write(proceed);
}

main();
