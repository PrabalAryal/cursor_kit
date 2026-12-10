---
name: compliance-validation
description: Use when changing .cursor rules, hooks, permissions, ESLint policy, or verifying those controls still fire. Not for application feature work.
---

# Compliance validation

Put each check in one place:

- Mechanical (secrets, SQL, denied paths) → `hooks/scripts/lib/patterns.js`
- Lint/style → `.compliance/eslint.config.js` + `.cursor/eslint/project-rules.js`
- Allow/ask/deny → `permissions.json` (enforced by `approval-check.js`)
- On/off → `hooks/hooks-config.json`, then `npm run hooks:sync`
- Judgment → `rules/global/standity-rules.mdc` or a glob-scoped custom rule
- Multi-step workflow → a skill, not a rule

After editing a hook, run `npm test` and `npm run hooks:sync`. Don't
duplicate a hook check into a rule.

Cursor loads `.cursor/hooks.json`. That file is generated from
`hooks/hooks.json` + `hooks-config.json`. Edit the copy under `hooks/`,
then sync.
