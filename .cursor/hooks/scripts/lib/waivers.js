/**
 * Waiver format: `// compliance:ignore <TICKET-ID> <YYYY-MM-DD> [reason]`.
 * A waiver suppresses findings on its line only while it is valid: the ticket
 * looks like ABC-123, the date is a real calendar date, not in the past, and
 * at most MAX_WAIVER_DAYS ahead. Dates are compared in UTC so CI and local
 * runs agree. `kind` "no-test" parses `// compliance:no-test <TICKET-ID>
 * <YYYY-MM-DD>` (file-level, whole-line comment) with the same rules.
 */
const MAX_WAIVER_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const MARKERS = {
  ignore: /compliance:ignore\b(.*)$/,
  // File-level: must be a whole-line comment, never trailing code or a string.
  "no-test": /^\s*\/\/\s*compliance:no-test\b(.*)$/,
};
const TICKET = /^[A-Z][A-Z0-9]+-\d+$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcDay(date) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function parseDate(text) {
  const match = ISO_DATE.exec(text || "");
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return ms;
}

/**
 * Returns null when the line has no marker, otherwise
 * { status: "valid" | "malformed" | "expired" | "too-far", ticket, expires, reason }.
 */
function parseWaiver(line, now = new Date(), kind = "ignore") {
  const found = MARKERS[kind].exec(String(line || ""));
  if (!found) return null;
  const [ticket = "", expires = "", ...rest] = found[1].trim().split(/\s+/);
  const waiver = { ticket, expires, reason: rest.join(" ") };

  const expiry = parseDate(expires);
  if (!TICKET.test(ticket) || expiry === null) {
    return { ...waiver, status: "malformed" };
  }
  const today = utcDay(now);
  if (expiry < today) return { ...waiver, status: "expired" };
  if (expiry > today + MAX_WAIVER_DAYS * DAY_MS) {
    return { ...waiver, status: "too-far" };
  }
  return { ...waiver, status: "valid" };
}

function isValidWaiver(line, now = new Date(), kind = "ignore") {
  const waiver = parseWaiver(line, now, kind);
  return Boolean(waiver && waiver.status === "valid");
}

/** Best waiver of a kind found in file text: valid wins, else first seen. */
function findFileWaiver(text, now = new Date(), kind = "no-test") {
  let first = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    const waiver = parseWaiver(line, now, kind);
    if (!waiver) continue;
    if (waiver.status === "valid") return waiver;
    first = first || waiver;
  }
  return first;
}

module.exports = { MAX_WAIVER_DAYS, parseWaiver, isValidWaiver, findFileWaiver };
