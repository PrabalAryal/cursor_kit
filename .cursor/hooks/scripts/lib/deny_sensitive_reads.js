const { isDenied } = require("./patterns");
const { isHookEnabled } = require("./hook_toggle");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function denyUnreadable(why) {
  out({
    permission: "deny",
    user_message: `Blocked: the sensitive-file check could not run (${why}). Failing closed.`,
    agent_message: "The sensitive-file check failed, so this read is denied.",
  });
}

async function main() {
  if (!isHookEnabled("deny_sensitive_reads")) {
    out({ permission: "allow" });
    return;
  }

  const raw = await readStdin();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    denyUnreadable("input was empty or not valid JSON");
    return;
  }

  const filePath = String(payload.file_path || "");
  const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
  const opts = {
    cwd: payload.cwd || roots[0] || process.cwd(),
    content: typeof payload.content === "string" ? payload.content : undefined,
  };
  if (filePath && isDenied(filePath, opts)) {
    out({
      permission: "deny",
      user_message: `Blocked: ${filePath} matches a sensitive-file pattern and can't be read into agent context.`,
    });
    return;
  }

  out({ permission: "allow" });
}

main().catch((error) => denyUnreadable(error && error.message ? error.message : "error"));
