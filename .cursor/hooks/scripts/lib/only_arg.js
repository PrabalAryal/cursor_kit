/**
 * `--only=<name>` parsing for the turn-end check scripts. An unknown, empty
 * or bare `--only` is an error, never "run everything" and never a pass.
 */
function parseOnly(argv, allowed) {
  const arg = argv.find((a) => a === "--only" || a.startsWith("--only="));
  if (arg === undefined) return { only: "" };
  const value = arg.startsWith("--only=") ? arg.slice("--only=".length) : "";
  if (!allowed.includes(value)) {
    const list = allowed.length > 0 ? allowed.join(", ") : "none";
    return { error: `unknown --only value "${value}" (allowed: ${list})` };
  }
  return { only: value };
}

/** Prints an incomplete result and sets a non-zero exit code. */
function rejectOnly(error) {
  process.stdout.write(JSON.stringify({ incomplete: error }));
  process.stderr.write(`${error}\n`);
  process.exitCode = 2;
}

module.exports = { parseOnly, rejectOnly };
