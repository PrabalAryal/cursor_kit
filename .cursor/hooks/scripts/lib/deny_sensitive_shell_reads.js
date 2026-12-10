const { isDenied } = require("./patterns");
const { isHookEnabled } = require("./hook_toggle");

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function shellSplit(command) {
  const parts = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < command.length; i += 1) {
    const char = command[i];
    if ((char === '"' || char === "'") && quote === char) {
      quote = null;
      continue;
    }
    if ((char === '"' || char === "'") && !quote) {
      quote = char;
      continue;
    }
    if (/\s/.test(char) && !quote) {
      if (current.trim()) {
        parts.push(current.trim());
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

function denyUnreadable(why) {
  out({
    permission: "deny",
    user_message: `Blocked: the sensitive-file check could not run (${why}). Failing closed.`,
    agent_message: "The sensitive-file check failed, so this command is denied.",
  });
}

async function main() {
  if (!isHookEnabled("deny_sensitive_shell_reads")) {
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

  const command = String(payload.command || "");
  if (!command.trim()) {
    out({ permission: "allow" });
    return;
  }

  const roots = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : [];
  const opts = { cwd: payload.cwd || roots[0] || process.cwd() };
  for (const token of shellSplit(command)) {
    const candidate = token.replace(/^@/, "");
    if (candidate && isDenied(candidate, opts)) {
      out({
        permission: "deny",
        user_message: `Blocked: shell command references ${JSON.stringify(candidate)}, which matches a sensitive-file pattern.`,
        agent_message: "Do not read or copy sensitive credential files via the shell. Use env/config patterns instead.",
      });
      return;
    }
  }

  out({ permission: "allow" });
}

main().catch((error) => denyUnreadable(error && error.message ? error.message : "error"));
