# Hooks

`hooks.json` — registry (Cursor also gets a copy at `.cursor/hooks.json` via `npm run hooks:sync`).
`hooks-config.json` — per-machine on/off.
`scripts/approval-check.js` — permissions and sensitive-file access.
`scripts/compliance-check.js` — format, lint, tests, scans, evidence.
`scripts/lib/` — implementation modules; do not register these in hooks.json.
