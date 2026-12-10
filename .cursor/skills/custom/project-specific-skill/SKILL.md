---
name: project-specific-skill
description: Use when changing this Customer API's ESLint policy, Express/src layout, or other repo-only conventions. Do not copy into another codebase unchanged.
---

# Project-specific (Customer API)

This is an Express/Node API (`src/**/*.ts`), not a React app.

Lint lives in `.compliance/eslint.config.js` (vendor recommended) plus
`.cursor/eslint/project-rules.js` (the delta). Change rules there, never
in `.mdc` files. Document each override in `.cursor/eslint/README.md`.

Layering for when `src/` exists: controllers → services → repositories.
`dependency-cruiser` enforces that. Don't import controllers from
services/repositories.

Realtime/pipeline work: follow
`rules/custom/045-realtime-pipeline-discipline.mdc` when those files match.
