# ESLint policy — Customer API

## Previous policy (superseded)

> We are not running ESLint plain with a vendor ruleset. Plugins are
> installed and registered, then we hand-pick a small set of rules from
> each one — we don't inherit a vendor `recommended`/`strict` preset
> wholesale.

## Current policy

`.compliance/eslint.config.js` now **extends each vendor plugin's `recommended` flat
config** as the baseline, and layers a small, explicit set of
project-specific overrides on top from [`project-rules.js`](./project-rules.js).

Rationale for the change: hand-picking rules from scratch silently drops
protections vendors add over time (new bug-pattern rules, security
advisories, etc.). Overriding a documented delta on top of `recommended`
is easier to audit and keep current than re-curating a bespoke list by
hand.

## Vendor baselines in use

| Plugin | Config used | Scope |
|---|---|---|
| `@eslint/js` | `configs.recommended` | all `.js/.ts/.jsx/.tsx` |
| `typescript-eslint` | `configs.recommended` (non type-checked) | all `.js/.ts/.jsx/.tsx` |
| `typescript-eslint` | `configs.recommendedTypeChecked` (`projectService`) | `src/**/*.ts`, excluding `*.test.ts` / `*.spec.ts` |
| `eslint-plugin-security` | `configs.recommended` | all `.js/.ts/.jsx/.tsx` |
| `eslint-plugin-promise` | `configs['flat/recommended']` | all `.js/.ts/.jsx/.tsx` |
| `eslint-plugin-react` | `configs.flat.recommended` | `**/*.{jsx,tsx}` only |
| `eslint-plugin-react-hooks` | `configs['recommended-latest']` | `**/*.{jsx,tsx}` only |
| `eslint-plugin-jsx-a11y` | `configs.recommended` | `**/*.{jsx,tsx}` only |
| `eslint-plugin-vitest` | `configs.recommended` | `**/*.test.ts` and `vitest.config.*` |
| `@angular-eslint/eslint-plugin` | pinned list `angularRules` (the plugin exports no `configs`; list = rules with `meta.docs.recommended`, selector/prefix rules excluded) | `src/**/*.ts` |
| `@angular-eslint/eslint-plugin-template` | pinned list `angularTemplateRules` (same derivation), `@angular-eslint/template-parser` | `**/*.html` |

### Type-checked lint scope

`recommendedTypeChecked` runs only on non-test `src/**/*.ts`, typed through
`parserOptions.projectService` against the root `tsconfig.json`. If that file
is missing, the block is replaced by `compliance/type-check-skipped`, an error
on every such file, so a skipped type check fails instead of passing.

### Why React/hooks/a11y are scoped to `.jsx/.tsx` only

This is an Express/Node API (`src/**/*.ts`), not a React app. Forcing
JSX-only rules on every `.ts` file would be pure noise; the recommended
configs are only registered for `**/*.{jsx,tsx}` files.

## Delta: project overrides on top of vendor recommended

All of the following live in [`project-rules.js`](./project-rules.js), not
in `.cursor/rules/*.mdc` — see
`.cursor/skills/custom/project-specific-skill/SKILL.md` for how to change this file.

| Rule | Override | Why |
|---|---|---|
| `semi` | `error, always` | Team style |
| `quotes` | `error, double` | Team style |
| `no-console` | `warn` globally; `error` in `src/**/*.ts`; `off` in `**/logger.ts` | Console output in the API source goes through the logger module only |
| `no-floating-promises` / `no-misused-promises` / `await-thenable` | `error`, type-checked scope above | Pinned so a vendor preset change cannot drop them |
| `no-var` | `error` | Team style |
| `import/no-unresolved` | `error` (with `import/resolver` settings for `.ts`) | No `eslint-import-resolver-typescript` dependency; default node resolver taught about `.ts` instead |
| `@typescript-eslint/no-unused-vars` | `error` (vendor default is `warn`), `_`-prefix ignore pattern | Team convention for intentionally-unused args/vars |
| `@typescript-eslint/explicit-function-return-type` | `warn` | Encourages explicit API contracts without blocking legacy code |
| `security/detect-object-injection` | `off` | Idiomatic dynamic property access throughout this codebase is not a real injection vector; genuine untrusted-input cases should use a targeted `eslint-disable` with justification |
| `promise/always-return` | `warn` (vendor default is `error`) | Legacy `.then()` chains not all migrated yet |
| `@typescript-eslint/no-require-imports` / `no-var-requires` | `warn` in `src/**/*.ts`, `off` in root CJS tooling configs | Some untyped third-party modules are still `require()`d in `src/`; tooling configs (`.compliance/eslint.config.js` itself) are plain CommonJS by design |
| `react/react-in-jsx-scope` | `off` | Not applicable to this repo's React version, kept for parity |
| `jsx-a11y/alt-text` | `warn` | Kept as a warning, not blocking |
| `vitest/valid-describe-callback` | `error` | Catches a real class of broken test files |
| `boundaries/dependencies` | `error` in `src/**/*.{ts,js}`; default allow, forbidden: controllers -> repositories, services -> controllers, repositories -> controllers/services | Layer split; layers and forbidden pairs come from the active profile in `profiles.js` (`compliance.profile.json`; none for generic) (`element-types` is deprecated in plugin v7) |
| `@typescript-eslint/naming-convention` | `warn`, scoped to `src/**/*.ts` | Compliance requirement: enforce naming conventions automatically; `warn` not `error` until legacy names are swept |
| `check-file/filename-naming-convention`, `check-file/folder-naming-convention` | `warn`, `src/**/*.{ts,html}` and `src/**/` only; kebab-case base name, any middle extension allowed (`ignoreMiddleExtensions`); patterns in `NAMING_PATTERNS` | Naming standard without breaking existing projects. With `--max-warnings=0` in the turn-end hook these warnings still fail that check |

## Changing this policy

Edit `project-rules.js` and/or the vendor baseline list in
`.compliance/eslint.config.js`. Do not add lint rules to `.cursor/rules/custom/100-lang-
typescript.mdc` or any always-on rule file — see
`.cursor/skills/global/cursor-stack-governance/SKILL.md` for why, and
`.cursor/skills/custom/project-specific-skill/SKILL.md` for the workflow.

The `.cursor/hooks/quality_check.js` hook runs this exact config (via
`node_modules/.bin/eslint` / `eslint/bin/eslint.js`) with `--fix` then
`--max-warnings=0` after every file edit, so changes here take effect
immediately for the agent, not just for `npm run lint`.
