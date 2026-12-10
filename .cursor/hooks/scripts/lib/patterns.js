const fs = require("fs");
const os = require("os");
const path = require("path");

function fnmatch(value, pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*")
    .replace(/\?/g, ".");

  return new RegExp(`^${escaped}$`).test(value);
}

// Quoted credential assignment. Kept deliberately narrow so it can block a
// commit: the value must be >= 8 chars and contain a digit, and identifiers such
// as tokenType / secretName / passwordField are ignored. Entropy-based detection
// is Gitleaks' job; this is only a fast first line of defence.
const SECRET_PATTERNS = [
  new RegExp(
    "(api[_-]?key|secret|token|passwd|password)" +
      "(?!\\w*(Type|Name|Id|Header|Url|Uri|Label|Field|Path|Prefix|Length|Expir\\w*|Endpoint|Schema|Param\\w*|Placeholder|Regex|Pattern))" +
      "\\w*\\s*[:=]\\s*[\"']" +
      "(?=[A-Za-z0-9_\\-./+=!@#$%^&*~]*\\d)[A-Za-z0-9_\\-./+=!@#$%^&*~]{8,}[\"']",
    "i",
  ),
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN (RSA|EC|OPENSSH|PGP) PRIVATE KEY-----/,
];

const RAW_SQL_PATTERN = new RegExp(
  "(SELECT|INSERT|INTO|UPDATE|DELETE)\\b.{0,80}?[\"'].*?[\"']\\s*(\\+|%|\\.format\\(|f[\"'])",
  "i",
);

const AUTH_BYPASS_PATTERNS = [
  /\b(skip|bypass|disable)[_-]?auth(entication|orization)?\b/i,
  /\brequire[dsd]?[_-]?auth(entication|orization)?\s*[:=]\s*false\b/i,
  /\bauth(entication|orization)?\s*[:=]\s*(false|none|null)\b/i,
  /\bverify\s*[:=]\s*false\b.{0,20}(jwt|token|cert|ssl|signature)/i,
  /\bif\s*\(\s*true\s*\)\s*(\{|return)\s*.{0,20}(auth|login|permission)/i,
];

const CORS_WILDCARD_PATTERN =
  /(access-control-allow-origin['"]?\s*[:=]\s*['"]\*['"]|\borigin\s*:\s*['"]\*['"])/i;

const EVAL_PATTERN = /\beval\s*\(|\bnew\s+Function\s*\(/;

const COMMAND_INJECTION_PATTERN =
  /\b(exec|execSync|spawn|spawnSync|execFile|execFileSync)\s*\(\s*(`|[^,)]*\+|[^,)]*\$\{)/;

const INSECURE_DESERIALIZE_PATTERN =
  /\b(unserialize|pickle\.loads|node-serialize|unpickle)\s*\(|\bJSON\.parse\s*\(\s*(req|request|ctx|body)\b/;

const PII_LOG_PATTERN =
  /\b(console\.(log|error|warn|info)|print|logger\.\w+)\s*\(.{0,80}(password|passwd|ssn|social[_-]?security|credit[_-]?card|api[_-]?key|secret|token)/i;

/**
 * Destructive/irreversible SQL — distinct from `RAW_SQL_PATTERN` above
 * (which flags string-concatenated/injectable SQL regardless of intent).
 * This flags statements that are syntactically safe but destroy data or
 * schema, per the Database and data compliance requirement: "Require
 * review for destructive SQL operations."
 */
const DESTRUCTIVE_SQL_PATTERNS = [
  /\bDROP\s+(TABLE|DATABASE|SCHEMA|COLUMN|INDEX)\b/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bDELETE\s+FROM\s+\w+\s*(;|$)/i, // DELETE FROM <table> with no WHERE clause
  /\bALTER\s+TABLE\s+\w+\s+DROP\b/i,
];

/** Shell commands that modify a database directly, outside the app's own migration tooling. */
const DATABASE_COMMAND_PATTERNS = [
  /\b(psql|mysql|mongosh|mongo|redis-cli)\b.*(?:\s-c\b|\s--command\b|\s<)/i,
  /\bdropdb\b/i,
  /\bpg_restore\b.*--clean\b/i,
  /\b(sequelize(-cli)?|knex|prisma|alembic|django)\b.*\b(migrate|db:migrate|upgrade|downgrade|db:drop)\b/i,
];

/** Deploy / release commands — require approval per "Deploy to UAT or production." */
const DEPLOY_COMMAND_PATTERNS = [
  /\bpm2\s+(start|restart|reload|deploy)\b/i,
  /\b(kubectl)\s+(apply|delete|rollout)\b/i,
  /\bdocker\s+(push|deploy)\b/i,
  /\b(serverless|sls)\s+deploy\b/i,
  /\bterraform\s+(apply|destroy)\b/i,
  /\bnpm\s+run\s+deploy\b/i,
  /\b(eb|heroku|fly|railway)\s+deploy\b/i,
];

function findDestructiveSql(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    if (DESTRUCTIVE_SQL_PATTERNS.some((pattern) => pattern.test(line))) {
      findings.push(line.trim().slice(0, 120));
    }
  }

  return findings;
}

function isDatabaseCommand(command) {
  return DATABASE_COMMAND_PATTERNS.some((pattern) => pattern.test(String(command || "")));
}

function isDeployCommand(command) {
  return DEPLOY_COMMAND_PATTERNS.some((pattern) => pattern.test(String(command || "")));
}

const DENY_PATTERNS = [
  "*.env",
  "*.env.*",
  "**/secrets/**",
  "**/.secrets/**",
  "*.pem",
  "id_rsa",
  "id_ed25519",
  "*credentials*.json",
  "*.pfx",
  "*.p12",
  "**/.aws/credentials",
  "**/.aws/config",
  "**/.netrc",
  "**/.git-credentials",
  "**/.docker/config.json",
  "**/.dockercfg",
  "**/.kube/config",
  "**/.ssh/*",
];

// Readable templates: the only .env* names that are not denied.
const ENV_TEMPLATE_BASENAME = /^\.env\.(example|sample|template|dist)$/;
const ENV_PATTERNS = new Set(["*.env", "*.env.*"]);

// Denied by path alone when no options are given; with options the file
// content decides (see isDenied).
const CONTENT_CHECKED_PATTERNS = ["*.key", "**/.npmrc"];
const CONTENT_LIMIT = 64 * 1024;
const NPMRC_AUTH_LINE = /(^|:)\s*(_authToken|_auth|_password|username)\s*=/im;
const PRIVATE_KEY_HEADER = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

function matchesAny(patterns, normalized, base) {
  const anchored = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return patterns.some(
    (pattern) =>
      fnmatch(normalized, pattern) ||
      fnmatch(anchored, pattern) ||
      fnmatch(base, pattern),
  );
}

function resolveForRead(filePath, opts) {
  const home = opts.home || os.homedir();
  let p = String(filePath);
  if (p === "~" || p.startsWith("~/")) p = path.join(home, p.slice(1));
  else if (/^\$\{?HOME\}?\//.test(p)) p = path.join(home, p.replace(/^\$\{?HOME\}?/, ""));
  return path.resolve(opts.cwd || process.cwd(), p);
}

/** First 64 KB of a file as a latin1 string; null if it does not exist. Throws on other errors. */
function readHead(absPath) {
  let fd;
  try {
    fd = fs.openSync(absPath, "r");
  } catch (error) {
    if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return null;
    throw error;
  }
  try {
    if (fs.fstatSync(fd).isDirectory()) return null;
    const buffer = Buffer.alloc(CONTENT_LIMIT);
    const read = fs.readSync(fd, buffer, 0, CONTENT_LIMIT, 0);
    return buffer.subarray(0, read).toString("latin1");
  } finally {
    fs.closeSync(fd);
  }
}

function isSameFile(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return a === b;
  }
}

/**
 * Content-aware verdict for the *.key and .npmrc globs (fail closed: any
 * read error other than "does not exist" denies).
 */
function contentDenies(base, abs, opts) {
  if (base === ".npmrc" && isSameFile(abs, path.join(opts.home || os.homedir(), ".npmrc"))) {
    return true;
  }
  let text;
  try {
    text =
      typeof opts.content === "string"
        ? opts.content.slice(0, CONTENT_LIMIT)
        : readHead(abs);
  } catch {
    return true;
  }
  if (text === null) return false;
  if (base === ".npmrc") return NPMRC_AUTH_LINE.test(text);
  return text.includes("\0") || PRIVATE_KEY_HEADER.test(text);
}

/**
 * Path-only check by default. With `opts` ({ cwd, home, content }) the
 * `*.key` and `.npmrc` globs are decided by file content (first 64 KB) and
 * a nonexistent file is allowed. `~/.npmrc` is always denied.
 */
function isDenied(filePath, opts) {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  const base = normalized.split("/").pop() || "";
  const isTemplate = ENV_TEMPLATE_BASENAME.test(base);
  const patterns = isTemplate
    ? DENY_PATTERNS.filter((pattern) => !ENV_PATTERNS.has(pattern))
    : DENY_PATTERNS;

  if (matchesAny(patterns, normalized, base)) return true;
  if (!matchesAny(CONTENT_CHECKED_PATTERNS, normalized, base)) return false;
  if (!opts) return true;
  return contentDenies(base, resolveForRead(filePath, opts), opts);
}

function findSecrets(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(line)) {
        findings.push(line.trim().slice(0, 120));
        break;
      }
    }
  }

  return findings;
}

function findRawSql(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    if (RAW_SQL_PATTERN.test(line)) {
      findings.push(line.trim().slice(0, 120));
    }
  }

  return findings;
}

function findAuthBypass(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    for (const pattern of AUTH_BYPASS_PATTERNS) {
      if (pattern.test(line)) {
        findings.push(line.trim().slice(0, 120));
        break;
      }
    }
  }

  return findings;
}

function findCorsWildcard(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    if (CORS_WILDCARD_PATTERN.test(line)) {
      findings.push(line.trim().slice(0, 120));
    }
  }

  return findings;
}

function findEvalOnInput(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    if (EVAL_PATTERN.test(line)) {
      findings.push(line.trim().slice(0, 120));
    }
  }

  return findings;
}

function findCommandInjection(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    if (COMMAND_INJECTION_PATTERN.test(line)) {
      findings.push(line.trim().slice(0, 120));
    }
  }

  return findings;
}

function findInsecureDeserialization(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    if (INSECURE_DESERIALIZE_PATTERN.test(line)) {
      findings.push(line.trim().slice(0, 120));
    }
  }

  return findings;
}

function redactSensitive(text) {
  return String(text || "")
    .replace(/AKIA[0-9A-Z]{16}/g, "AKIA[REDACTED]")
    .replace(/-----BEGIN [A-Z ]+PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]")
    .replace(
      /((?:api[_-]?key|secret|token|passwd|password)\w*\s*[:=]\s*)(["'][^"']{4,}["'])/gi,
      "$1[REDACTED]",
    );
}

function findPiiLogging(text) {
  const findings = [];
  const lines = String(text || "").split(/\r?\n/);

  for (const line of lines) {
    if (line.startsWith("+++")) continue;
    if (PII_LOG_PATTERN.test(line)) {
      findings.push(line.trim().slice(0, 120));
    }
  }

  return findings;
}

module.exports = {
  SECRET_PATTERNS,
  DENY_PATTERNS,
  isDenied,
  findSecrets,
  findRawSql,
  findAuthBypass,
  findCorsWildcard,
  findEvalOnInput,
  findPiiLogging,
  findDestructiveSql,
  findCommandInjection,
  findInsecureDeserialization,
  redactSensitive,
  isDatabaseCommand,
  isDeployCommand,
};
