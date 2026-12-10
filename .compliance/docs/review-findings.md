# Review findings (Compliance Kit v1.6.3)

Goal: enforceable controls for agent-written code with human oversight. Stack: Angular + TS, new and old projects.
Authoritative gate must be CI + branch protection + CODEOWNERS, not agent hooks.

## Confirmed defects
1. `// compliance:ignore <any 3+ chars>` waives any finding (secret, eval). Agent can self-waive.
2. Unprotected policy files: eslint.config.js, package.json scripts, vitest.config.js, .semgrepignore, .prettierignore, angular.json. tsconfig.json is protected (blocks agent alias edits).
3. CI runs checker scripts from the PR branch; a PR can edit the checker. CODEOWNERS handle is a placeholder; no required checks.
4. RAW_SQL regex misses `"SELECT .. " + id` and template-literal SQL. Command-injection regex misses `exec(cmd)` with a prebuilt variable.
5. Angular lint is empty: @angular-eslint/eslint-plugin never registered; html block has `rules: {}`.
6. compliance_setup.js crashes with no package.json; it overwrites start/test/build/typecheck and pins framework versions. DONE (P2-2): setup creates a missing package.json, adds only absent names, gates Angular packages on a declared @angular/core.
7. `tsc --noEmit` with no tsconfig prints help, exits 1, reported to agent as a type failure.
8. Regression: --passWithNoTests in quality_check.js and vitest.config.js; missing vitest recorded as "pass"; pre-commit runs no tests.
9. Speed: stop hook chain is serial (eslint x2, full tsc, vitest related, depcruise src, gitleaks per file, semgrep); list files deleted before checks run, so a timeout silently drops the check; loop_limit 2; CI builds twice (typecheck = ng build).
10. Deny list over-broad: blocks .env.example, *.key, .npmrc. Gitleaks allowlists all *.test.* files. DONE (P2-3a): templates readable, .npmrc/*.key content-checked; the Gitleaks test-file allowlist is still open.
11. Rules assume Express (^src/controllers); controller->repository is only warn; no folder/file naming checks; no-console is warn; no type-checked lint (no-floating-promises).
12. 045-realtime-pipeline-discipline.mdc is a test fixture, not a real rule.
13. `npm install` / `npm ci` crashes (npm 10.9.x arborist `edgesOut` bug) on a clean project with the kit's pinned devDependencies; eslint-plugin-vitest@0.5.4 peers ESLint 8 while the kit pins ESLint 9. Workaround: legacy-peer-deps. CI runs `npm ci`, so it fails the same way until the dependency set is fixed (P2).

## Plan
P0: branch protection + real CODEOWNERS + required workflow; protect policy files; replace bare compliance:ignore with ticket ID + expiry + CI waiver report.
P1a: tiers (per-edit <2s denies only; turn-end ~30s parallel changed-files; pre-commit staged only; CI authoritative, one build).
P1b: type-checked ESLint, eslint-plugin-boundaries, check-file naming, Angular rules registered.
P1c: regression (passWithNoTests false, vitest-missing = fail, test-required-for-changed-source, coverage ratchet).
P2: compliance:* script names, profiles (angular/express/generic), setup tolerant of no package.json/tsconfig, scoped deny list.

## Open items (found during P0)
- (a) `confirm_shell.js` `FRAMEWORK_TARGET` regex does not cover the new protected paths (package.json, angular.json, eslint/vitest config, tsconfig*.json, .semgrepignore, .prettierignore, .cursorignore), so `echo x > package.json` is not flagged.
- (b) One `confirm_shell` test ("asks for edits to framework files from the shell") fails when `COMPLIANCE_FRAMEWORK_OK=1` is set in the environment, because `decide()` reads `process.env` directly. It also fails on the untouched baseline.
- (c) The per-edit/test hooks run under Node 18 from nvm's default, where Vitest 4 cannot start (`styleText` missing from `node:util`; needs Node >= 20.12). A hook-time Node mismatch must be reported as "incomplete", not as a pass or a misleading test failure.
- (d) A valid waiver covers every rule on its line, not just the one it was granted for.
- (e) The waiver marker is matched anywhere on the line, including inside string literals.
- (f) Waiver ticket IDs are format-checked only, never verified against a tracker.
- (g) Waivers with an expiry more than 90 days out that are already on main are listed by the report but never fail it.
- (h) Expired waivers turn main red on every push, because the report scans the whole tree, not just the pushed diff.
- (i) Formatting is enforced only in CI (`npm run format:check`), and CI cannot reach that step until the `npm ci` crash (item 13) is fixed. Pre-commit (`compliance_gate.js --pre-commit`) has no format check, and since P1a the agent edit path (`format_after_edit.js`) no longer runs prettier.
- (j) Changed-file list trim and check-log writes are not atomic: `trimList` reads then rewrites the list, and `recordCheck` reads, modifies and rewrites one JSON file, so a line appended or an entry written in between can be lost. Two turn-end runs for the same conversation at once (or orphaned detached checks after the orchestrator is killed) can trim each other's lines and delete each other's in-flight marker.
- (k) Per-edit script crashes are ignored: the `afterFileEdit` path discards every result, so a crashed list-append script means that file is never checked at turn end.
- (l) A timeout (or any incomplete-only result) at `loop_count >= 1` never reaches the agent; it is recorded in the check log only.
- (m) tsc covers only what the picked tsconfig includes: a changed `.ts` file outside `include`, or a spec file when only `tsconfig.app.json` exists, is never type-checked, yet tsc reports a pass.
- (n) The stop budget is not capped when the generated `.cursor/hooks.json` is missing or has no stop timeout, so Cursor can kill the run before the orchestrator reports; the next turn only sees the in-flight marker note.
- (o) ESLint, tsc and Vitest share one changed-files list, so while Vitest is incomplete (for example the hook runs on Node < 20.12), ESLint and tsc re-run on the same files every turn.
- (p) `framework-guard.js` (preToolUse) is `failClosed: false`, so a crash in it allows the edit. DONE (P2-3a): failClosed true, and invalid or empty JSON denies.

## Open items (found during P1b-1)
- (q) A root `tsconfig.json` that does not include a `src/**/*.ts` file (or has no inputs at all) makes that file a projectService parsing error. Lint fails, so it is not a false pass, but every other rule for that file is hidden until the tsconfig is fixed. The missing-tsconfig marker only covers the "no file" case, and only checks the root, not nested `tsconfig.*.json` (for example Angular's `tsconfig.app.json`).
- (r) The kit repo itself has no `tsconfig.json` and no `src/`, so in this repo the type-checked block always takes the skip-marker path; it is exercised only by `tests/compliance/p1b_lint.test.js`.
- (s) Turning `no-console` into an error, and the full `recommendedTypeChecked` set (for example `require-await`, `no-unsafe-*`), will flag existing code in adopting projects; there is no migration or baseline mode.
- (t) Timing was measured on a 2-file fixture only (about 1.1 s per pass, about 0.4 s over the untyped run). Cost on a real Angular project, where projectService loads the whole program, is unmeasured.
## Open items (found during P1b-2)
- (u) Layer paths live in two places: `LAYERS` in `.cursor/eslint/project-rules.js` and the `^src/...` regexes in `.dependency-cruiser.cjs`. Changing one does not change the other. DONE (P2-3b): both read `.cursor/eslint/profiles.js`.
- (v) Path aliases (for example `@app/services/x` from tsconfig `paths`) are not resolved: the node resolver only knows relative paths, so an aliased import is invisible to `boundaries/dependencies`. Relative extensionless imports are covered by `tests/compliance/p1b_boundaries.test.js`.
- (w) `eslint-plugin-boundaries` is pinned to exactly 7.4.1: 7.4.2 to 7.4.4 were published less than 14 days before this change. Its peer range is `eslint >=6`, so the legacy-peer-deps workaround is not needed for it.
- (x) eslint-plugin-boundaries (7.4.1 and 7.2.1) pulls in picomatch with advisory GHSA-fc5q-39xc-vjpf (high, ReDoS) via @boundaries/elements; npm's suggested fix is a downgrade that still has high advisories. Also adds handlebars and uglify-js transitively. Revisit when a fixed picomatch is available; fallback is no-restricted-imports zones.
- (y) npm audit already fails on a clean install (17 high before eslint-plugin-boundaries, 21 after), all from picomatch advisory GHSA-fc5q-39xc-vjpf; no patched picomatch exists (latest 4.0.7 is flagged). The audit gate is red in the turn-end hook and would be in CI. Needs an exception mechanism with ticket and expiry, like waivers (P1c/P2).

## Open items (found during P1b-3)
- (z) Naming rules are `warn`, but the turn-end hook runs ESLint with `--max-warnings=0`, so naming warnings fail that check for the agent while `npm run lint` and CI stay green. Profile-based severity is P2.
- (aa) The `lint` script glob skips `.html`, so Angular template rules (and `src/**/*.html` naming) are not enforced in CI; they only run through `npx eslint .` and the hooks.
- (ab) `eslint-plugin-check-file` adds more high advisories through micromatch/picomatch (same cause as item y).
- (ac) `eslint-plugin-vitest@0.5.4` (ESLint 8 era) is pinned by the kit and drags in `@typescript-eslint/utils` 7.x, which conflicts with @angular-eslint 22 (needs ^8); ties to item 13. Replacing it is P2. P1b-3 works around it with a direct `@typescript-eslint/utils` ^8 devDependency (8.72.1; 8.72.2 was under 14 days old).
- (ad) Before that fix, the Angular TS rules could not be loaded on a clean install (every rule crashed with `"undefined" is not valid JSON`); it was invisible here because the kit has no `src/` files.
- (ae) The installed @angular-eslint plugins export no `configs`; the recommended lists are pinned in `project-rules.js` from `meta.docs.recommended`, so a plugin upgrade that adds recommended rules is not picked up automatically (the test only catches renames and removals).

## Open items (found during P1c-1)
- (af) Test-required (CI) accepts any changed file under `tests/` as evidence for every source file in the diff. Weak by design; per-file mapping is not attempted for `tests/`.
- (ag) `vitest related` exits 0 when nothing is related, so the old `--passWithNoTests` call was a hidden pass. The turn-end step now detects "No test files found" in the output text, which depends on Vitest's message wording.
- (ah) P1c-1 covers `passWithNoTests`, no-related-tests and test-required-for-changed-source (item 8, partly done). Still open: coverage ratchet, pre-commit running no tests, missing vitest recorded as pass in other paths.

## Open items (found during P1c-2)
- (ai) `.githooks/pre-push` is bypassable with `--no-verify`; CI is the authority. It tests the working tree, not the pushed commit content, so uncommitted edits can change the result.
- (aj) The CI coverage step cannot run until the `npm ci` crash (item 13) is fixed. The ratchet is verified here only on fixtures, since the kit has no `src/` and no `coverage-baseline.json`.
- (ak) The batch rule (one run above 10 files) is copied into `pre-push`, not imported, because `quality_check.js` does not export it; the two can drift.
- (al) The ratchet compares totals only, with a 0.01-point tolerance; a new uncovered file can be offset by gains elsewhere. Coverage excludes follow `EXCLUDED_SUFFIXES`, so those files are never measured.
- (am) Plain npm install/npm ci fails (npm 10.9 arborist edgesOut crash, ERESOLVE from eslint-plugin-vitest@0.5.4 peering ESLint 8) while legacy-peer-deps works (654 packages). Bisect: swapping eslint-plugin-vitest for @vitest/eslint-plugin does not fix it and no single plugin removal does; trigger not isolated. Workaround: legacy-peer-deps in setup and CI. Root cause deferred.

## Open items (found during P2-2)
- (am) Deferred cosmetic edits: hint text still names plain scripts in tools/run.js, security_scan.js, coverage-ratchet.js, format_after_edit.js, sync_hooks.js, hooks-config.json, hooks/README.md, .githooks/*, the compliance-validation skill, and the README command table. Plain names remain as aliases, so nothing breaks.
- (an) The `/tools/` marker matches any path containing `/tools/`, so a project's own `src/tools/` is protected too; only `/tools/bin/` is excluded. CODEOWNERS uses `/tools/*.js` (GitHub has no negation). DONE (P2-3a): `/tools/`, `/.githooks/`, `/.github/` and `/coverage-baseline.json` anchor to the repo root when a root is known.
- (ao) `tools/*.js` and `compliance_setup.js` are outside the `lint` script globs and fail the type-checked ESLint rules (`no-require-imports`, quotes); not enforced today, same as the existing `tools/run.js`.
- (ap) Setup matches `@vitest/coverage-v8` to an exact declared vitest version, else the installed one; a range with nothing installed is skipped with a notice, so a first `--no-install` run on such a project leaves coverage unconfigured until a re-run.
- (aq) Non-Angular projects get `typescript-eslint` (peer: typescript) without `typescript`; setup only prints a notice.
- (ar) Plain `typecheck` is added as `node tools/compliance_typecheck.js` only when absent; the kit's own `typecheck` (ng build) and `build` stay, and `compliance:build` reports NOT APPLICABLE here because the kit does not declare @angular/core.

## Open items (found during P2-3a)
- (as) `framework-guard.js` allows valid JSON with no recognised file path, so an unknown tool payload shape is not checked; confirm with a real Cursor payload.
- (at) `protect_framework.js` and `compliance_gate.js` call `isProtectedFrameworkPath` without a root, so they still match `/tools/` unanchored.
- (au) The content check reads the first 64 KB when the hook runs; the file can change between the check and the agent's read, and a private key header after 64 KB is not seen.
- (av) `confirm_shell` and `compliance_gate` crashes are still swallowed by `approval-check.js`; only the two deny scripts and invalid input fail closed.
- (aw) Shell tokens are resolved against the payload cwd; paths built by variables or substitution (other than `~` and `$HOME`) are not content-checked.
- (ao) deny_sensitive_shell_reads blocks commands that merely mention a sensitive name (for example passing .env as test input), not only commands that read the file; over-blocking costs agent turns. Consider matching only tokens used as command arguments.

## Open items (found during P2-3b)
- (ba) Profiles: `compliance.profile.json` (`angular` | `express` | `generic`), definitions in `.cursor/eslint/profiles.js`. Generic and a missing file mean no layer, Angular or check-file rules; unknown value, bad JSON or a missing key throws. Angular rules are now off for express and generic (item 11 and (z) only partly addressed: naming is still `warn` where on).
- (bb) The kit repo has no profile file, so it lints as generic; Angular template rules no longer run on its `.html` files. Lint counts of existing files are unchanged.
- (bc) CI blocks (CRITICAL) a `src/` tree with no `compliance.profile.json`, and deleting the file is a protected-path change. A local run without the file still falls back to generic silently.
- (bd) The installed typescript 6.x is outside dependency-cruiser 16's supported range (<6.0.0), so `depcruise` analyses no `.ts` file here; the profile layer rules are verified on `.js` fixtures only.
- (be) `.dependency-cruiser.cjs` now `require`s `profiles.js`; the `.cjs` file is outside the ESLint CommonJS block, so `npx eslint .` reports `require`/`__dirname` as undefined there (not in the `lint` script globs).
- (bf) `confirm_shell` `FRAMEWORK_TARGET` (open item (a)) still does not cover `compliance.profile.json` or `.cursor/eslint/`, so a shell redirect into them is not flagged.
- (bg) Angular `features` units are the direct sub-folders of `src/app/features/`; a file placed directly in `features/` is not a layer element. Path aliases stay unresolved (item (v)).
