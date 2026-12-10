const fs = require("fs");
const path = require("path");
const { STATE_DIR } = require("./paths");

function logPath(conversationId) {
  const dir = path.join(STATE_DIR, "compliance_reports");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${conversationId || "unknown"}_checks.json`);
}

function loadChecks(conversationId) {
  const file = logPath(conversationId);
  if (!fs.existsSync(file)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function recordCheck(conversationId, check) {
  try {
    const existing = loadChecks(conversationId);
    existing.push({
      timestamp: new Date().toISOString(),
      ...check,
    });
    fs.writeFileSync(logPath(conversationId), JSON.stringify(existing, null, 2));
  } catch {
    // Evidence is best-effort.
  }
}

module.exports = { loadChecks, recordCheck, logPath };
