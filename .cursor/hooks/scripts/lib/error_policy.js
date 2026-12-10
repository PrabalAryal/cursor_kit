/**
 * Error classes from the compliance requirements:
 *
 *   No Errors              — stay quiet
 *   Confirmation Not Required — apply the fix
 *   Confirmation Required  — report, wait for approval
 *   Non-Fixable Errors     — concise explanation, do not rewrite
 *
 * Layout-only ESLint fixes (semicolons, quotes, whitespace) are the
 * confirmation-not-required class. Anything else ESLint can --fix is
 * confirmation-required. Findings with no fix payload are non-fixable.
 */
function classifyEslintJson(jsonText) {
  let results;
  try {
    results = JSON.parse(jsonText);
  } catch {
    return { autoApply: [], confirm: [], explain: [], parseError: true };
  }

  const confirm = [];
  const explain = [];

  for (const file of Array.isArray(results) ? results : []) {
    const filePath = file.filePath || "";
    for (const msg of file.messages || []) {
      const loc = `${filePath}:${msg.line || 0}:${msg.column || 0}`;
      const rule = msg.ruleId || "unknown";
      const text = `${loc} ${rule} ${msg.message}`;
      if (msg.fix) {
        confirm.push(text);
      } else {
        explain.push(text);
      }
    }
  }

  return { autoApply: [], confirm, explain, parseError: false };
}

function formatQualityFollowup(classified) {
  const parts = [];
  if (classified.explain.length > 0) {
    parts.push(
      "Non-fixable issues (explain only — do not rewrite unrelated files):\n" +
        classified.explain.slice(0, 40).join("\n"),
    );
  }
  if (classified.confirm.length > 0) {
    parts.push(
      "Fixable issues that need confirmation before applying. Ask the user, then run `npx eslint --fix` on the edited files only:\n" +
        classified.confirm.slice(0, 40).join("\n"),
    );
  }
  return parts.join("\n\n").slice(0, 4000);
}

module.exports = { classifyEslintJson, formatQualityFollowup };
