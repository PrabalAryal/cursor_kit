# Installing the Compliance Kit

Kit version: see `.compliance/VERSION`. The kit-owned files outside
`.compliance/` and everything setup changes are listed in
`.compliance/MANIFEST.json`.

## Prerequisites

- `git`, with the project already initialised as a repository (setup sets the hooks path).
- Node `22.22.3` or newer in 22, or `24.15.0` or newer (the Angular packages
  in `package-lock.json` declare `^22.22.3 || ^24.15.0 || >=26.0.0`).
- Access to `github.com`: setup downloads Gitleaks and Opengrep from GitHub
  releases (`.compliance/tools/install.js`) into `.compliance/tools/bin/`.
- `npm` (setup runs `npm install --legacy-peer-deps`).

## Install

1. Copy these into the project root. Merge, never overwrite (see "If you
   already have `.cursor/` or `.github/`" below):
   - `.compliance/` (the acceptance test leaves out its `tests`, `docs`, `bin`
     and `state` folders; copying them is optional)
   - `.cursor/`
   - `.github/` (it holds `workflows/compliance.yml` and `CODEOWNERS`)
   - `.cursorignore` (the acceptance test does not copy it; the kit lists it as
     kit-owned, so copy it or merge its lines into your own)
2. From the project root run `node .compliance/setup.js`.
3. Replace the CODEOWNERS handle (see below) and restart Cursor so it loads
   `.cursor/hooks.json`.
4. Verify: `node .compliance/tools/run.js lint`, then `test` and
   `typecheck` (same names as the `compliance:*` scripts; run `run.js` with
   no argument to list them).

`node .compliance/setup.js --no-install` only updates `.gitignore`, the kit's
own `package.json`, the profile, the manifest and the Git hooks path; it skips
`npm install` and the tool download.

## What setup changes

Outside `.compliance/`, setup writes only `.gitignore` and sets one Git config
value. Inside `.compliance/` it writes `compliance.profile.json` (only if
absent), `MANIFEST.json`, and `package.json`, `.gitignore` and `node_modules`
for the kit's own devDependencies.

By default setup never creates or edits the project's `package.json` or
`node_modules`, in any layout. The kit's tools use the project's own
eslint, tsc and vitest when installed and fall back to the kit's install. Run
checks with `node .compliance/tools/run.js <check>`. If the project's
`package.json` already holds kit scripts from an earlier setup, setup reports
"adopted layout detected" and leaves them alone. `--adopt` restores the older
model: it writes the `compliance:*` scripts and devDependencies into the
project's `package.json`, as described next.

- `--adopt` only, `package.json`: created (private) if missing. Adds the `compliance:*` scripts
  and the plain aliases (`lint`, `test`, `typecheck`, ...) only when the name
  is absent. It rewrites a script only when its value is exactly an old kit
  default. Adds the kit's `devDependencies` only when the package is not
  already declared. Angular scripts and packages are added only when
  `@angular/core` is declared. `@vitest/coverage-v8` is added at exactly the
  project's Vitest version, or skipped with a notice.
- `.gitignore`: one managed block between `# >>> compliance-kit` and
  `# <<< compliance-kit <<<` (ignores `.compliance/tools/bin/*`). The block is
  replaced in place; the rest of the file is untouched.
- Git hooks: `git config core.hooksPath .compliance/githooks`. A different
  existing hooks path is left unchanged with a notice, except the old kit
  `.githooks`.
- Profile: `.compliance/compliance.profile.json`, created when absent as
  `angular` (`@angular/core` declared), `express` (`express` declared or
  `src/controllers` exists) or `generic`.

## If you already have `.cursor/` or `.github/`

Merge file by file. Do not replace a folder. Keep your own workflows, rules and
CODEOWNERS lines; add the kit's files next to them. `MANIFEST.json` lists
which files are the kit's. If you already have `.cursorignore` or
`CODEOWNERS`, add the kit's lines to yours.

If you already have `.cursor/hooks.json`, merge your entries into `.cursor/hooks/hooks.json` (the definition) before you run setup: `npm run hooks:sync` regenerates `.cursor/hooks.json` from it and would overwrite yours.

## CODEOWNERS handle

`.github/CODEOWNERS` uses the placeholder `@compliance-team`. Replace every
occurrence with your own GitHub team or user, for example
`@your-org/platform-leads`. Until you do, code-owner review protects nothing.

## Profile

`.compliance/compliance.profile.json` is `{"profile": "angular"}`,
`{"profile": "express"}` or `{"profile": "generic"}`. To change it, edit the
file and commit it (CODEOWNERS-reviewed). An unknown value makes the profile
loader throw. Setup never overwrites an existing profile.

## Upgrading

Replace `.compliance/` and the kit files listed in `MANIFEST.json` with the new
version (keep your own files, and back up `.compliance/compliance.profile.json` and `.compliance/coverage-baseline.json` first: both live inside the folder you are replacing, and a lost baseline lets coverage restart from a lower number), then re-run
`node .compliance/setup.js`. Setup is idempotent and lists, but never deletes,
old root files from the previous layout.

## Uninstall

There is no uninstall script. By hand: delete `.compliance/` and the files in
`MANIFEST.json`; remove the `compliance:*` scripts and the kit `devDependencies`
it lists from `package.json`; remove the `.gitignore` block; run
`git config --unset core.hooksPath`.

## How to read the signals

- **trusted-gate red on a PR that changes protected files.** The job runs the
  base branch's checker against the PR. A changed protected path (hooks, rules,
  permissions, workflows, CODEOWNERS, `.compliance/`, `package.json`,
  `tsconfig*.json`, and so on) is a critical finding: "requires CODEOWNERS
  review and an approved override to merge". Red is expected; a code owner
  reviews and approves.
- **trusted-gate red again after the merge.** On a push to `main` or `master`
  the same scan diffs the previous tip to the new one, so the same change
  shows red again. The workflow calls this an audit signal, not a block.
  There is nothing to fix.
- **Waivers.** A false positive is waived on its line with
  `// compliance:ignore <TICKET-ID> <YYYY-MM-DD> [reason]`. The ticket looks
  like `ABC-123`; the date must be a real date, not in the past and at most 90
  days ahead. A malformed or too-far waiver suppresses nothing. The `waivers`
  job lists every waiver and fails if any has expired.
- **INCOMPLETE.** A check did not finish (a tool is missing or failed to
  start). It is not a pass. Run `npm run compliance:tools:setup` and `npm run compliance:tools:verify`,
  then re-run. An evidence report whose checks were skipped has result
  `incomplete`.

## Known limits

- The first push to a new branch fails trusted-gate by design: there is no
  base commit (`github.event.before` is all zeros), so the job fails closed.
- `waivers` fails on a first PR: the base branch has no `waiver-report.js`
  yet, and the job says a bootstrap PR needs an approved override.
- Node below 22.22.3 triggers the Angular CLI engines warning.
- Only tested on Linux. The Git hooks are shell scripts, so on Windows use Git Bash or WSL; macOS is untested.
- Branch protection (required checks and required code-owner review) needs a
  paid GitHub plan for private repositories. Without it, nothing forces the
  workflow or CODEOWNERS review.
- CODEOWNERS no longer lists the root files of the previous layout
  (`/tools/`, `/.gitleaks.toml`, `/.githooks/` and similar); `/.compliance/`
  covers their replacements.
