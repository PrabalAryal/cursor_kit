const fs = require("fs");
const path = require("path");
const {
  findSecrets,
  findRawSql,
  findAuthBypass,
  findCorsWildcard,
  findEvalOnInput,
  findPiiLogging,
  findCommandInjection,
  findInsecureDeserialization,
} = require("./patterns");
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
  const stateDir = path.join(STATE_DIR, "dev_time_nudge");
  fs.mkdirSync(stateDir, { recursive: true });
  return path.join(stateDir, `${conversationId}.json`);
}

function loadFindings(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(data) ? data.map(String) : [];
  } catch {
    return [];
  }
}

async function main() {
  if (!isHookEnabled("dev_time_nudge_detect")) {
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
  const filePath = payload.file_path || "";
  const edits = Array.isArray(payload.edits) ? payload.edits : [];
  const findings = [];

  for (const edit of edits) {
    const newText = String(edit && edit.new_string ? edit.new_string : "");
    if (findSecrets(newText).length > 0) {
      findings.push(`Possible hardcoded secret just written in ${filePath}.`);
    }
    if (findRawSql(newText).length > 0) {
      findings.push(
        `Possible raw/concatenated SQL just written in ${filePath}.`,
      );
    }
    if (findAuthBypass(newText).length > 0) {
      findings.push(
        `Possible auth bypass / disabled auth check just written in ${filePath}.`,
      );
    }
    if (findEvalOnInput(newText).length > 0) {
      findings.push(
        `Possible eval()/Function() on untrusted input just written in ${filePath}.`,
      );
    }
    if (findCorsWildcard(newText).length > 0) {
      findings.push(
        `Possible permissive CORS wildcard just written in ${filePath}.`,
      );
    }
    if (findPiiLogging(newText).length > 0) {
      findings.push(
        `Possible PII/secret value being logged just written in ${filePath}.`,
      );
    }
    if (findCommandInjection(newText).length > 0) {
      findings.push(
        `Possible command injection just written in ${filePath}.`,
      );
    }
    if (findInsecureDeserialization(newText).length > 0) {
      findings.push(
        `Possible insecure deserialization just written in ${filePath}.`,
      );
    }
  }

  if (findings.length > 0) {
    const stateFile = statePath(conversationId);
    const combined = [...new Set([...loadFindings(stateFile), ...findings])];
    fs.writeFileSync(stateFile, JSON.stringify(combined));
  }

  process.stdout.write(JSON.stringify({}));
}

main();
