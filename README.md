# Compliance Kit

The Compliance Kit adds layered safeguards and repeatable checks to code written
by AI agents in Cursor. It combines AI guidance, Cursor hooks, Git hooks and a CI
workflow. AI rules and skills guide behavior; automated checks provide
enforcement where configured.

For install details, what setup changes and how to read the signals, see
[INSTALL.md](INSTALL.md).

## Supported layouts

- **Single repo:** the kit sits in the repository root, next to `src`.
- **Multi-repo base folder:** the kit sits in a folder above many independent
  projects (for example `project/` with `Apis/`, `Frontend/`, `Tools/`). Each
  edited file is checked inside the project it belongs to: the nearest nested
  `.git`, otherwise the nearest `package.json`. Files that belong to the base
  folder itself (README, scripts) get framework protection only. Files outside
  the kit folder are reported as "not attributed to any app".

In both layouts the kit never creates or edits a project's `package.json`,
`package-lock.json` or `node_modules`.

## One-time setup

Needs Node.js 22 or newer (22.22.3 or newer for Angular 22 projects), git and
Cursor.

1. Copy `.cursor`, `.compliance` and `.cursorignore` into the project root
   (single repo) or into the base folder (multi-repo).
2. From that folder, run:

   ```sh
   node .compliance/setup.js
   ```

   Setup installs the kit's own tools into `.compliance/` (its private
   `package.json` and `node_modules`), downloads Gitleaks and Opengrep, and
   configures the Git hooks: for the repo itself, and for every nested repo it
   finds below the folder. It leaves a repo alone if that repo already has a
   different `core.hooksPath` (for example husky) and prints a skip line.
3. Install each project's own dependencies the normal way. Checks use the
   project's own eslint, tsc and vitest first and fall back to the kit's copy;
   the report notes `kit install` when the fallback is used. Without a project
   install, expect extra TypeScript errors that are not real findings.
4. Open the project (or the base folder) in Cursor, and restart Cursor so it
   loads `.cursor/hooks.json`.

If Gitleaks or Opengrep fail to start with `EACCES`, restore the executable bit:
`chmod +x .compliance/tools/bin/*`.

## How compliance checks work

The kit has four layers:

1. **Cursor rules, skills and agents** provide coding guidance and separate
   review workflows. They guide the AI; they are not enforcement by themselves.
2. **Cursor hooks** run during agent work. They protect sensitive reads, guard
   risky shell commands, block edits to compliance-framework files, and run
   quality and security checks at the end of each agent turn.
3. **Git hooks** cover commits made outside Cursor too. The pre-commit hook
   checks the staged change and scans it for secrets; pre-push runs related
   tests. The commit-message hook warns if a ticket key such as `ABC-123` is
   missing; it does not block the commit. In a multi-repo folder each nested
   repo runs the kit's hooks from the parent folder.
4. **CI.** A GitHub Actions workflow is included in `github/workflows/`. It was
   written for the `--adopt` layout and GitHub; other CI systems need their own
   pipeline that checks out the kit and runs the same checks.

### The turn-end report

After each agent turn the kit reports the failed checks, labelled with the
project they belong to, for example `[Apis/customerapi]`. A check marked
INCOMPLETE did not finish and is not a pass. When something fails, the report is
sent back to the agent as an automatic follow-up (at most two per task). A single
edit reports every existing problem in the files it touched, not only new ones.

### Checks

Depending on the event and the enabled tools:

- TypeScript type checking, ESLint and relevant Vitest tests (a changed source
  file needs a sibling test or a valid waiver).
- Architecture checks for circular dependencies and prohibited module
  boundaries (dependency-cruiser).
- Secret scanning with Gitleaks and static analysis with Opengrep (a
  Semgrep-compatible tool).
- Dependency vulnerability audits.
- A compliance gate for risky patterns: hardcoded secrets, raw SQL,
  authentication bypasses, `eval`, command injection and insecure
  deserialization. Other patterns, such as wildcard CORS and PII logging, may be
  reported as warnings.
- JSON evidence reports recording check results.

The checklist the kit maps to is `.cursor/compliance-checklist.json`. Having a
check configured does not mean a project passes it.

## Protections

- Reads of `.env` files and other secret files are denied, through the file
  tool and through shell commands such as `cat .env`.
- The agent's edit tool cannot change framework files (`.cursor/hooks`,
  `.compliance`, `permissions.json`, `hooks-config.json`), and shell commands
  that write to those paths are denied. Maintainers can start Cursor with
  `COMPLIANCE_FRAMEWORK_OK=1` to edit them. That switches the protection off, so
  do not leave it exported in a shell you also use for tests, and quit Cursor
  fully before relaunching without it.
- Destructive git commands are denied for the agent: `git reset`, `git clean`,
  `git rebase`, `git branch -d/-D`, `git stash drop/clear` and force pushes in
  the common forms. A person can still run them in their own terminal. A force
  flag placed after the branch name (`git push origin main -f`), a `+branch`
  refspec and `git -C <dir> push -f` are not matched.
- Commands the kit marks "ask" (`git push`, `git commit`, package installs) rely
  on Cursor honoring the prompt, which it may not. Do not treat them as a
  guarantee. Protect `main` with branch policies on the server.

## Useful commands

Run from the project or base folder:

| Command | Purpose |
| --- | --- |
| `node .compliance/tools/run.js lint` | Run ESLint. |
| `node .compliance/tools/run.js typecheck` | Run the project's TypeScript check. |
| `node .compliance/tools/run.js test` | Run the Vitest suite. |
| `node .compliance/tools/run.js format:check` | Check formatting with Prettier. |
| `node .compliance/tools/run.js depcruise` | Check architecture rules. |
| `node .compliance/tools/run.js secrets` | Scan for secrets. |
| `node .compliance/tools/run.js semgrep` | Run the configured static-analysis rules. |
| `node .compliance/tools/run.js tools:verify` | Verify that the required tools run. |
| `node .compliance/tools/run.js report` | Generate a compliance evidence report. |
| `node .compliance/setup.js --hooks` | Link the Git hooks in nested repos. |

In an `--adopt` layout the same checks are available as `npm run compliance:*`
scripts.

## Configuration and customization

- **Turn features on or off:** edit `.cursor/hooks/hooks-config.json`. Under
  `hooks` and `tools`, set an entry to `false` to switch it off or `true` to
  switch it on (for example `tsc`, `eslint`, `vitest`, `npm_audit`, `semgrep`).
  Use the untracked `.cursor/hooks/hooks-config.local.json` for settings that
  apply only to your machine. The turn-end time limit is `budgets.stop_ms`
  (default 30000; at least 15000 and capped at the stop hook's timeout minus 10
  seconds).
- **Hook registry:** edit `.cursor/hooks/hooks.json` and regenerate
  `.cursor/hooks.json` from it, which is the file Cursor reads.
- **Command permissions:** `.cursor/permissions.json` holds the allowlist
  (`terminalAllowlist`), the commands that ask for approval
  (`sensitiveOperations`), the hard-denied patterns (`denylist.patterns`) and
  the default for unknown commands (`unknownCommands`, `allow` by default; set
  it to `"ask"` for an ask-first policy).
- **Lint policy:** edit `.cursor/eslint/project-rules.js` and
  `.compliance/eslint.config.js`.
- **Security rules:** update `.cursor/hooks/scripts/lib/patterns.js`,
  `.compliance/.gitleaks.toml` or `.compliance/.semgrep.yml`, and add or update
  tests under `.compliance/tests/`.
- **AI guidance:** add language or framework guidance under
  `.cursor/rules/custom/`. Global rules affect all applicable chats; review
  changes to them carefully.
- **Code review of kit changes:** use `CODEOWNERS` on GitHub, or a required
  reviewer policy on the kit's branch in Azure DevOps.
- **False positives:** a `// compliance:ignore` line needs a ticket key and an
  unexpired date; see the waiver format in
  `.cursor/hooks/scripts/lib/waivers.js`.


