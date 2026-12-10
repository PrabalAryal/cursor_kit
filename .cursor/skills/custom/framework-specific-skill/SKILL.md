---
name: framework-specific-skill
description: Use when TypeScript/JS guidance is needed that ESLint cannot express. Not for semicolon/quote/import rules.
---

# Framework-specific

TS/JS (see also `rules/custom/100-lang-typescript.mdc`, glob-loaded):
match surrounding Express/Node idioms; handle async errors; colocate
`*.test.ts`.

Don't add formatting or unused-var rules here — those are ESLint/Prettier.
