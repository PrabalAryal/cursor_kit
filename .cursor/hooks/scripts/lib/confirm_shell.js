/**
 * beforeShellExecution gate. Reads `.cursor/permissions.json` as the single
 * source of truth for the allow/ask split.
 *
 * The command is split into segments (`;  &&  ||  |  &  newline`, quote-aware)
 * and EVERY segment is judged on its own, so `git status && git push` can no
 * longer ride on the allowlisted `git status`.
 *
 *   deny  : hard-denied pattern anywhere in the command (never overridable),
 *           or a write to a path `framework_paths.js` treats as protected
 *           (COMPLIANCE_FRAMEWORK_OK=1 skips only that framework deny)
 *   ask   : sensitive operation (git write, install, db, deploy, npx <pkg>),
 *           risky command (rm, curl, ssh, sudo, docker run ...), command
 *           substitution, or pipe-into-a-shell
 *   allow : every segment is allowlisted
 *   other : `permissions.unknownCommands` ("allow" default, "ask" = strict)
 *
 * A sensitive operation is waved through only if the user's prompt this turn
 * (captured by prompt-capture.js) names that operation, and it is not a
 * force/hard/clean variant. Risky commands and substitutions always ask.
 */
const fs = require("fs");
const path = require("path");
const { isHookEnabled } = require("./hook_toggle");
const { isDatabaseCommand, isDeployCommand } = require("./patterns");
const { isProtectedFrameworkPath } = require("./framework_paths");
const { PERMISSIONS_PATH, STATE_DIR } = require("./paths");

const PROMPT_DIR = path.join(STATE_DIR, "prompts");

const GIT_WRITE =
  /^git\s+(?:(?:-c|-C)\s+\S+\s+|--[\w-]+(?:=\S+)?\s+)*(push|commit|reset|clean|rebase)\b/;
const PKG_MANAGER =
  /^(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|ci|update|upgrade|up|remove|rm|uninstall|dedupe|link)\b/;
const PKG_RUNNER = /^(?:npx|bunx|pnpm\s+dlx|yarn\s+dlx)\b/;
const RISKY =
  /^(?:sudo|rm|rmdir|del|erase|rd|remove-item|chmod|chown|chgrp|curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|ssh|scp|sftp|rsync|nc|ncat|docker\s+(?:run|exec|rm|rmi|system\s+prune))\b/;
const SHELL_SINKS = /^(?:sh|bash|zsh|dash|fish|pwsh|powershell|cmd|python3?|node|ruby|perl)\b/;
const ALWAYS_ASK = /(--force|--hard|--no-verify|\s-f\b|\bclean\s+-)/;
const PATH_WRITE_CMDS = new Set([
  "cp",
  "mv",
  "rm",
  "truncate",
  "ln",
  "chmod",
  "install",
]);
const GIT_TREE_WRITES = new Set([
  "checkout",
  "restore",
  "reset",
  "clean",
  "stash",
]);

function loadPermissions() {
  try {
    return JSON.parse(fs.readFileSync(PERMISSIONS_PATH, "utf8"));
  } catch {
    return {
      terminalAllowlist: [],
      sensitiveOperations: {},
      denylist: { patterns: [] },
    };
  }
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    process.stdin.on("end", () =>
      resolve(Buffer.concat(chunks).toString("utf8")),
    );
  });
}

function normalize(command) {
  return String(command || "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Quote-aware split. Returns segments plus flags for constructs we cannot
 * reason about statically (`$(...)`, backticks) and for pipes into a shell.
 */
function splitCommand(command) {
  const text = String(command || "");
  const segments = [];
  let current = "";
  let quote = null;
  let lastOp = "";
  let hasSubstitution = false;
  let pipesToShell = false;

  const flush = (op) => {
    const seg = normalize(current);
    if (seg) {
      if (lastOp === "|" && SHELL_SINKS.test(seg.toLowerCase())) {
        pipesToShell = true;
      }
      segments.push(seg);
    }
    current = "";
    lastOp = op;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      if (quote !== "'" && (ch === "`" || (ch === "$" && text[i + 1] === "("))) {
        hasSubstitution = true;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "`" || (ch === "$" && text[i + 1] === "(")) {
      hasSubstitution = true;
    }
    if (ch === "\n" || ch === ";") {
      flush(ch);
    } else if (ch === "&" || ch === "|") {
      const doubled = text[i + 1] === ch;
      flush(doubled ? ch + ch : ch);
      if (doubled) i += 1;
    } else {
      current += ch;
    }
  }
  flush("");
  return { segments, hasSubstitution, pipesToShell };
}

function isAllowlisted(command, allowlist) {
  const normalized = normalize(command).toLowerCase();
  return (allowlist || []).some((entry) => {
    const needle = normalize(entry).toLowerCase();
    return normalized === needle || normalized.startsWith(`${needle} `);
  });
}

function matchPhrase(command, phrases) {
  const lower = normalize(command).toLowerCase();
  return (
    (phrases || []).find((phrase) => lower.includes(phrase.toLowerCase())) ||
    null
  );
}

function readStoredPrompt(payload) {
  const id = payload && payload.conversation_id;
  if (!id) return "";
  try {
    return fs.readFileSync(
      path.join(PROMPT_DIR, `${String(id).replace(/[^\w-]/g, "_")}.txt`),
      "utf8",
    );
  } catch {
    return "";
  }
}

function promptNamesOperation(prompt, phrase, segment) {
  const text = String(prompt || "").toLowerCase();
  if (!text) return false;
  const seg = normalize(segment).toLowerCase();
  if (text.includes(seg)) return true;
  const op = String(phrase || "")
    .toLowerCase()
    .trim();
  if (!op) return false;
  const verb = op.split(" ").pop();
  const negated = (needle) =>
    new RegExp(
      `(don'?t|do not|never|without|no)\\s+(?:\\w+\\s+){0,2}${needle}`,
    ).test(text);
  const named = (needle) =>
    new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(
      text,
    ) && !negated(needle);
  return named(op) || named(verb);
}

function isUserExplicitRequest(payload, command, phrase) {
  const p = payload || {};
  if (
    p.user_explicit === true ||
    p.initiated_by === "user" ||
    p.source === "user"
  ) {
    return true;
  }
  const prompts = [
    p.prompt,
    p.user_prompt,
    p.last_user_message,
    p.user_message,
    readStoredPrompt(p),
  ].filter(Boolean);
  return prompts.some((prompt) =>
    promptNamesOperation(prompt, phrase, command),
  );
}

function classifySensitive(command, permissions) {
  const ops = permissions.sensitiveOperations || {};
  const lower = normalize(command).toLowerCase();

  const gitMatch = lower.match(GIT_WRITE);
  const vcPhrase = matchPhrase(command, ops.versionControl);
  if (gitMatch || vcPhrase) {
    return {
      kind: "version control",
      phrase: gitMatch ? `git ${gitMatch[1]}` : vcPhrase,
      user_message: `This Git operation can discard work or rewrite shared history. Approve to run:\n${command}`,
      agent_message:
        "Wait for the user to approve this Git operation before retrying. If the user explicitly asked for it this turn, do not ask again in chat — the approval prompt is the gate.",
    };
  }

  const pkgMatch = lower.match(PKG_MANAGER);
  const pkgPhrase = matchPhrase(command, ops.packageManagement);
  if (pkgMatch || pkgPhrase) {
    return {
      kind: "package management",
      phrase: pkgPhrase || pkgMatch[0],
      user_message: `This installs or updates packages. Approve to run:\n${command}`,
      agent_message:
        "Wait for the user to approve the install/update before retrying.",
    };
  }

  const dbPhrase = matchPhrase(command, ops.database);
  if (isDatabaseCommand(command) || dbPhrase) {
    return {
      kind: "database",
      phrase: dbPhrase || "database",
      user_message: `This modifies a database directly. Approve to run:\n${command}`,
      agent_message:
        "Wait for the user to approve the database change. If it's a destructive operation, confirm the migration-safety review was done first.",
    };
  }

  const deployPhrase = matchPhrase(command, ops.deployment);
  if (isDeployCommand(command) || deployPhrase) {
    return {
      kind: "deployment",
      phrase: deployPhrase || "deploy",
      user_message: `This deploys or releases to an environment. Approve to run:\n${command}`,
      agent_message:
        "Wait for the user to approve the deployment before retrying.",
    };
  }

  return null;
}

function classifyRisky(command, allowlist) {
  const lower = normalize(command).toLowerCase();
  if (isAllowlisted(command, allowlist)) return null;
  if (PKG_RUNNER.test(lower)) {
    return {
      kind: "package runner",
      user_message: `This downloads and runs a package. Approve to run:\n${command}`,
      agent_message:
        "npx/dlx executes remote code. Wait for the user to approve, or use a locally installed script instead.",
    };
  }
  if (RISKY.test(lower)) {
    return {
      kind: "risky command",
      user_message: `This command can delete files, reach the network, or elevate privileges. Approve to run:\n${command}`,
      agent_message:
        "Wait for the user to approve this command. Prefer a narrower, non-destructive alternative if one exists.",
    };
  }
  return null;
}

function ask(message, agentMessage) {
  return {
    permission: "ask",
    user_message: message,
    agent_message: agentMessage,
  };
}

function commandBase(word) {
  const base = String(word || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .toLowerCase();
  return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

function stripEnv(words) {
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i += 1;
  return words.slice(i);
}

function frameworkRoot(payload) {
  const p = payload || {};
  if (p.cwd) return p.cwd;
  if (Array.isArray(p.workspace_roots) && p.workspace_roots[0]) {
    return p.workspace_roots[0];
  }
  return process.cwd();
}

function isFrameworkTarget(token, root) {
  const cleaned = String(token || "")
    .replace(/^['"]|['"]$/g, "")
    .replace(/[;,]+$/g, "");
  if (!cleaned || cleaned === "/dev/null" || cleaned === "nul") return false;
  return isProtectedFrameworkPath(cleaned, root);
}

/** Quote-aware words plus file redirect targets (`>`, `>>`, `&>`, `2>`). */
function tokenize(segment) {
  const words = [];
  const redirects = [];
  let cur = "";
  let quote = null;
  let i = 0;
  const s = String(segment || "");

  const flushWord = () => {
    if (cur) words.push(cur);
    cur = "";
  };

  const parseGt = (at) => {
    let j = at + 1;
    if (s[j] === ">") j += 1;
    else if (s[j] === "|") j += 1;
    if (s[j] === "&") {
      const next = s[j + 1];
      if (next === "-" || (next && /\d/.test(next))) {
        j += 2;
        while (/\d/.test(s[j])) j += 1;
        return { end: j, file: false };
      }
    }
    return { end: j, file: true };
  };

  const readWord = (at) => {
    let text = "";
    let q = null;
    let j = at;
    while (j < s.length && /\s/.test(s[j])) j += 1;
    while (j < s.length) {
      const ch = s[j];
      if (q) {
        if (ch === q) q = null;
        else text += ch;
        j += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        q = ch;
        j += 1;
        continue;
      }
      if (/\s/.test(ch)) break;
      text += ch;
      j += 1;
    }
    return { text, end: j };
  };

  while (i < s.length) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t") {
      flushWord();
      i += 1;
      continue;
    }
    if (ch === "&" && s[i + 1] === ">") {
      flushWord();
      let j = i + 2;
      if (s[j] === ">") j += 1;
      const target = readWord(j);
      if (target.text) redirects.push(target.text);
      i = target.end;
      continue;
    }
    if (ch === ">") {
      if (/^\d+$/.test(cur)) cur = "";
      else flushWord();
      const op = parseGt(i);
      i = op.end;
      if (op.file) {
        const target = readWord(i);
        if (target.text) redirects.push(target.text);
        i = target.end;
      }
      continue;
    }
    cur += ch;
    i += 1;
  }
  flushWord();
  return { words, redirects };
}

function operandPaths(args) {
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const w = args[i];
    if (w === "--") {
      targets.push(...args.slice(i + 1));
      break;
    }
    if (w === "-t" || w === "--target-directory") {
      if (args[i + 1]) targets.push(args[i + 1]);
      i += 1;
      continue;
    }
    const eq = /^--target-directory=(.*)$/.exec(w);
    if (eq) {
      targets.push(eq[1]);
      continue;
    }
    if (w.startsWith("-")) continue;
    targets.push(w);
  }
  return targets;
}

function hasInPlace(cmd, argv) {
  if (cmd === "sed") {
    return argv.some(
      (w) =>
        w === "-i" ||
        w.startsWith("-i") ||
        w === "--in-place" ||
        w.startsWith("--in-place"),
    );
  }
  if (cmd === "perl") return argv.some((w) => /^-[A-Za-z0-9]*i/.test(w));
  return false;
}

function gitTreeWrite(argv) {
  if (commandBase(argv[0]) !== "git") return null;
  let i = 1;
  while (i < argv.length) {
    const w = argv[i];
    if (
      w === "-c" ||
      w === "-C" ||
      w === "--git-dir" ||
      w === "--work-tree" ||
      w === "--namespace"
    ) {
      i += 2;
      continue;
    }
    if (/^--(git-dir|work-tree|namespace)=/.test(w)) {
      i += 1;
      continue;
    }
    if (w.startsWith("-")) {
      i += 1;
      continue;
    }
    const sub = w.toLowerCase();
    if (!GIT_TREE_WRITES.has(sub)) return null;
    return operandPaths(argv.slice(i + 1));
  }
  return null;
}

function evalCode(argv) {
  const cmd = commandBase(argv[0]);
  const flags = {
    python: ["-c"],
    python2: ["-c"],
    python3: ["-c"],
    node: ["-e", "--eval"],
    nodejs: ["-e", "--eval"],
    ruby: ["-e"],
  }[cmd];
  if (cmd === "perl") {
    for (let i = 1; i < argv.length; i += 1) {
      const w = argv[i];
      if (w === "-e" || w === "-E") return argv[i + 1] || "";
      if (/^-[A-Za-z]*e/.test(w) && !w.startsWith("--")) {
        const rest = w.slice(w.search(/e/) + 1);
        return rest || argv[i + 1] || "";
      }
    }
    return null;
  }
  if (!flags) return null;
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    for (const flag of flags) {
      if (w === flag) return argv[i + 1] || "";
      if (w.startsWith(`${flag}=`)) return w.slice(flag.length + 1);
      if (
        flag.length === 2 &&
        w.startsWith(flag) &&
        !w.startsWith("--") &&
        w.length > 2
      ) {
        return w.slice(2);
      }
    }
  }
  return null;
}

function mentionsFrameworkPath(text, root) {
  const parts = String(text).split(/[^A-Za-z0-9_./~+-]+/);
  for (const part of parts) {
    if (!part) continue;
    const segs = part.split("/");
    for (let i = 0; i < segs.length; i += 1) {
      const sub = segs.slice(i).join("/");
      if (sub && isFrameworkTarget(sub, root)) return true;
    }
  }
  return false;
}

function powershellWrites(argv, segment, root) {
  const cmd = commandBase(argv[0]);
  if (cmd === "set-content" || cmd === "out-file") {
    return mentionsFrameworkPath(segment, root);
  }
  if (cmd === "powershell" || cmd === "pwsh") {
    return (
      /(?:^|[\s;'"'])(?:set-content|out-file)\b/i.test(segment) &&
      mentionsFrameworkPath(segment, root)
    );
  }
  return false;
}

function segmentWritesFramework(segment, root) {
  const { words, redirects } = tokenize(segment);
  if (redirects.some((target) => isFrameworkTarget(target, root))) return true;
  const argv = stripEnv(words);
  if (!argv.length) return false;
  const cmd = commandBase(argv[0]);
  const paths = operandPaths(argv.slice(1));
  if (cmd === "tee" && paths.some((target) => isFrameworkTarget(target, root))) {
    return true;
  }
  if (
    (cmd === "sed" || cmd === "perl") &&
    hasInPlace(cmd, argv) &&
    paths.some((target) => isFrameworkTarget(target, root))
  ) {
    return true;
  }
  if (
    PATH_WRITE_CMDS.has(cmd) &&
    paths.some((target) => isFrameworkTarget(target, root))
  ) {
    return true;
  }
  const gitPaths = gitTreeWrite(argv);
  if (gitPaths && gitPaths.some((target) => isFrameworkTarget(target, root))) {
    return true;
  }
  const code = evalCode(argv);
  if (code !== null && mentionsFrameworkPath(code, root)) return true;
  return powershellWrites(argv, segment, root);
}

function commandWritesFramework(command, root) {
  const { segments } = splitCommand(command);
  const list = segments.length ? segments : [normalize(command)];
  return list.some((segment) => segmentWritesFramework(segment, root));
}

function denyFrameworkWrite() {
  return {
    permission: "deny",
    user_message:
      "Blocked: this shell command writes a compliance-framework file.",
    agent_message:
      "Do not work around this denial and do not edit the file another way. Ask the user to make the edit.",
  };
}

function decide(command, permissions, payload) {
  const denyPatterns =
    (permissions.denylist && permissions.denylist.patterns) || [];
  if (denyPatterns.some((pattern) => command.includes(pattern))) {
    return {
      permission: "deny",
      user_message: `Blocked: this command matches a hard-denied pattern and cannot be approved around: ${command}`,
    };
  }

  const { segments, hasSubstitution, pipesToShell } = splitCommand(command);
  const allowlist = permissions.terminalAllowlist || [];

  if (
    process.env.COMPLIANCE_FRAMEWORK_OK !== "1" &&
    commandWritesFramework(command, frameworkRoot(payload))
  ) {
    return denyFrameworkWrite();
  }

  if (pipesToShell) {
    return ask(
      `This pipes output into a shell/interpreter. Approve to run:\n${command}`,
      "Do not pipe into a shell. Wait for the user to approve, or write the content to a file and review it first.",
    );
  }
  if (hasSubstitution) {
    return ask(
      `This command contains command substitution ($(...) or backticks). Approve to run:\n${command}`,
      "Rewrite the command without command substitution, or wait for the user to approve.",
    );
  }

  let unknownSeen = false;
  let firstAsk = null;

  for (const segment of segments) {
    const sensitive = classifySensitive(segment, permissions);
    if (sensitive) {
      const strong = ALWAYS_ASK.test(` ${segment.toLowerCase()}`);
      if (
        strong ||
        !isUserExplicitRequest(payload, segment, sensitive.phrase)
      ) {
        firstAsk = firstAsk || sensitive;
      }
      continue;
    }
    const risky = classifyRisky(segment, allowlist);
    if (risky) {
      firstAsk = firstAsk || risky;
      continue;
    }
    if (!isAllowlisted(segment, allowlist)) unknownSeen = true;
  }

  if (firstAsk) return ask(firstAsk.user_message, firstAsk.agent_message);

  if (unknownSeen && permissions.unknownCommands === "ask") {
    return ask(
      `This command is not on the allowlist. Approve to run:\n${command}`,
      "Wait for the user to approve this command, or use an allowlisted verification command.",
    );
  }
  return { permission: "allow" };
}

async function main() {
  if (!isHookEnabled("confirm_shell")) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  const raw = await readStdin();
  let payload = {};
  try {
    payload = JSON.parse(raw || "{}") || {};
  } catch {
    payload = {};
  }

  const command = normalize(payload.command);
  if (!command) {
    process.stdout.write(JSON.stringify({ permission: "allow" }));
    return;
  }

  const decision = decide(command, loadPermissions(), payload);
  process.stdout.write(JSON.stringify(decision));
}

if (require.main === module) {
  main();
}

module.exports = {
  normalize,
  splitCommand,
  isAllowlisted,
  isUserExplicitRequest,
  classifySensitive,
  classifyRisky,
  decide,
};
