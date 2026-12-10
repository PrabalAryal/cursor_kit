---
name: code-review
description: Use when committing, opening a PR, checking test gaps in a diff, or writing a changelog/API note for a behavior change. Do not use for routine edits.
---

# Code review

Work from the git diff only. Don't restyle unrelated files.

Commit/PR: conventional subject; summary; test plan; what you did not
verify. Never claim tests/review that didn't run.

Tests: cover logic you changed. Skip a brittle test rather than
inventing coverage. Prefer `*.test.ts` next to the code.

Docs: update only what public behavior/API/config changed. Point at
OpenAPI/README rather than writing a second spec.

Incident writeup: blameless, timeline, cause, fix, follow-ups — only
when asked.
