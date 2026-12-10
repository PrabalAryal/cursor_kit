# Compliance Kit

The Compliance Kit adds layered safeguards and repeatable checks to a software
project. It combines AI guidance, Cursor hooks, Git hooks, and GitHub Actions.
AI rules and skills guide behavior; automated checks provide enforcement where
configured.

For installing the kit, what setup changes, and how to read the CI signals,
see [INSTALL.md](INSTALL.md).

## One-time setup for each developer

1. Copy the kit files and folders into the existing project. Review any
   same-name project files before merging or replacing them.
2. From the project root, run:

   ```sh
   node .compliance/setup.js
   ```

   Setup never overwrites anything: it creates a private `package.json` if the
   project has none, and adds a script or dependency only when that name is
   absent (existing scripts and versions are kept; new keys go at the end).
   The kit commands are `compliance:*` scripts; the plain names are added only
   when free. Angular packages (`@angular/*`, `@angular-eslint/*`,
   `typescript`) are added only when `package.json` already declares
   `@angular/core`; otherwise a notice is printed. `@vitest/coverage-v8` is
   added only at exactly the project's Vitest version (skipped with a notice
   if it cannot be matched). It then runs `npm install --legacy-peer-deps`,
   configures the Git hooks for this clone, installs Gitleaks and Opengrep,
   and verifies the tools. Run `node .compliance/setup.js --no-install` to
   update `package.json` and the Git hooks only, with no install, tool
   download or verify step.
3. Restart Cursor so it loads `.cursor/hooks.json`.

The Git hook setup is skipped when the project directory is not a Git
repository. Configure the Git hooks again for each clone with
`npm run setup:hooks`. If hook tools are missing or a scan is reported as
skipped, run `npm run tools:setup` and then `npm run tools:verify`.

## How compliance checks work

The kit has four layers:

1. **Cursor rules, skills, and agents** provide coding guidance and separate
   review workflows. These guide the AI; they are not enforcement by
   themselves.
2. **Cursor hooks** run during agent work. They protect sensitive reads,
   request approval for risky shell commands, block unauthorized edits to
   compliance-framework files, format edited files, and run quality and
   security checks.
3. **Git hooks** cover commits made outside Cursor too. The pre-commit hook
   checks the staged change and scans staged files for secrets. The commit
   message hook warns if a ticket key such as `ABC-123` is missing; it does not
   block the commit.
4. **GitHub Actions** runs the full compliance workflow on pull requests and
   pushes to `main` or `master`.

### Checks and evidence

Depending on the event and enabled tools, checks include:

- TypeScript type checking, ESLint, Prettier, and relevant Vitest tests.
- Architecture checks for circular dependencies and prohibited module
  boundaries.
- Secret scanning with Gitleaks and static analysis with Opengrep (a
  Semgrep-compatible tool).
- Dependency vulnerability audits, including a production-dependency audit
  that fails on high or critical vulnerabilities.
- A compliance gate for risky patterns such as hardcoded secrets, raw SQL,
  authentication bypasses, `eval`, command injection, and insecure
  deserialization. Other patterns, including wildcard CORS and PII logging,
  may be reported as warnings.
- JSON evidence reports recording check results. A report can be incomplete
  when a scanner is skipped; a skipped check is not a pass.

### Requirement coverage and current status

The kit implements most of the controls in
`.cursor/compliance-checklist.json`, but having a check configured does not
mean the project has passed it. The current working copy is **not yet
compliant** with all checklist criteria:

| Requirement | Coverage | Current status in this copy |
| --- | --- | --- |
| Type safety | `typecheck` is wired into the scripts and CI. | Blocked: `tsconfig.json` and `angular.json` are absent, so the Angular typecheck cannot run. |
| Coding quality | ESLint runs locally and in CI. | Fails: ESLint reports 146 errors and 2 warnings. |
| Testing | Vitest runs locally and in CI. | The current unit suite passes: 45 tests across 7 files. CI has not been run here. |
| Security and secrets | The compliance gate, Gitleaks, and Opengrep/Semgrep-compatible rules are configured. | Scans must pass in the target project; they were not run as part of this status check. |
| Dependencies | High-severity `npm audit` checks are configured. | Not verified in this status check. |
| Architecture | Dependency-cruiser rules are configured. | Blocked: the check cannot run without `tsconfig.json`. |
| Documentation | AI guidance asks for public behavior changes to be documented. | Guidance only; it is not an automated documentation check. |
| Code review | `CODEOWNERS` identifies protected paths. | Incomplete until `@compliance-team` is replaced and GitHub branch protection requires code-owner approval. |
| Deployment | Risky deploy commands can require approval in Cursor. | Incomplete: release authorization and a rollback plan must be provided by the project’s operations process. |
| Traceability | The commit hook checks for a ticket key. | Warn-only; it does not block commits. |

Additional baseline checks on this copy: `npm run format:check` reports 14
files that need formatting, and `npm run depcruise` also fails because
`tsconfig.json` is missing. This directory is not a Git repository, so Git
hooks and GitHub branch protection could not be verified here. These results
describe this checkout and should be rerun after integrating the kit into the
target project.

The command policy also sets `unknownCommands` to `allow` by default. Teams
that require an ask-first policy for commands not explicitly recognized should
set it to `"ask"` in `.cursor/permissions.json`.

The GitHub workflow also builds the project and uploads its compliance report.
Use branch protection to require this workflow before merging. Code-owner
review also requires replacing the placeholder `@compliance-team` in
`.github/CODEOWNERS` and enabling required code-owner reviews in GitHub.
Deployment authorization and rollback remain part of the team's release
process, not checks implemented by this kit.

## Useful commands

| Command | Purpose |
| --- | --- |
| `npm run setup:hooks` | Configure `.compliance/githooks` for the current clone. |
| `npm run tools:setup` | Install Gitleaks and Opengrep. |
| `npm run tools:verify` | Verify that required local tools run. |
| `npm run hooks:sync` | Regenerate `.cursor/hooks.json` from the hook registry and configuration. |
| `npm run lint` | Run ESLint. |
| `npm run typecheck` | Run the project's TypeScript check. |
| `npm test` | Run the Vitest suite. |
| `npm run format:check` | Check formatting with Prettier. |
| `npm run depcruise` | Check architecture rules. |
| `npm run audit:prod` | Audit production dependencies for high-or-higher vulnerabilities. |
| `npm run secrets` | Scan the repository for secrets. |
| `npm run semgrep` | Run the configured static-analysis rules. |
| `npm run compliance:report` | Generate a compliance evidence report. |

Run the relevant checks before pushing; CI runs the full workflow on pull
requests and pushes to the configured branches.

## Configuration and customization

- **Hook registry:** Edit `.cursor/hooks/hooks.json`, then run
  `npm run hooks:sync`. `.cursor/hooks.json` is the generated file Cursor reads.
- **Hook defaults:** Edit `.cursor/hooks/hooks-config.json` to change team
  defaults. Use the untracked
  `.cursor/hooks/hooks-config.local.json` for machine-specific overrides.
- **Command permissions:** Edit `.cursor/permissions.json` to adjust the
  allowlist, approval prompts, and denied commands.
- **Lint policy:** Edit `.cursor/eslint/project-rules.js` and
  `.compliance/eslint.config.js`.
- **Security rules:** Update `.cursor/hooks/scripts/lib/patterns.js`,
  `.compliance/.gitleaks.toml`, or `.compliance/.semgrep.yml`; add or update tests under
  `.compliance/tests/`.
- **AI guidance:** Add language or framework guidance under
  `.cursor/rules/custom/`. Global rules affect all applicable chats; review
  changes to them carefully.
- **Framework protection:** Maintainers can start Cursor with
  `COMPLIANCE_FRAMEWORK_OK=1` to edit protected framework files. Review such
  changes and require code-owner approval through GitHub branch protection.

For an intentional false positive in a diff, add
`// compliance:ignore <reason>` on the relevant line. A written reason is
required.
