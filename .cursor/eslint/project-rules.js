/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain CommonJS, no type annotations */
/**
 * Customer API — project-specific ESLint rule overrides.
 *
 * This module is the ONLY place project lint policy lives. It is layered
 * on top of vendor `recommended` configs inside `.compliance/eslint.config.js`. Do
 * NOT duplicate any of these rules inside `.cursor/rules/*.mdc` — see
 * `.cursor/skills/custom/project-specific-skill/SKILL.md` for how to
 * change lint policy, and `.cursor/eslint/README.md` for the delta from vendor
 * defaults that this file represents.
 */

/**
 * Applies to every JS/TS/JSX/TSX file in the repo. Team style + a small
 * set of deltas from vendor `recommended` that we've decided we want
 * everywhere (not just in src/).
 */
const baseRules = {
  // --- Team style (previously hand-picked, still the team convention) ---
  semi: ["error", "always"],
  quotes: ["error", "double", { avoidEscape: true }],
  "no-console": "warn",
  "no-var": "error",

  // --- Import resolution (needs `import/resolver` settings — see below) --
  "import/no-unresolved": "error",

  // --- TypeScript deltas from vendor `recommended` -----------------------
  // Vendor `recommended` already sets `@typescript-eslint/no-unused-vars`
  // to "warn"; we bump to "error" but allow the team's `_`-prefixed
  // intentional-unused convention.
  "no-unused-vars": "off",
  "@typescript-eslint/no-unused-vars": [
    "error",
    { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
  ],
  "@typescript-eslint/explicit-function-return-type": [
    "warn",
    { allowExpressions: true, allowTypedFunctionExpressions: true },
  ],

  // security-plugin recommended flags this on every dynamic property
  // access (e.g. `obj[key]`), which is idiomatic in this codebase and not
  // a real injection vector where keys come from internal code, not user
  // input. Kept off; genuine untrusted-input cases should use a targeted
  // eslint-disable comment with a one-line justification instead.
  "security/detect-object-injection": "off",

  "promise/always-return": "warn",
};

/**
 * settings needed for `import/no-unresolved` to resolve `.ts` sources —
 * this repo has no `eslint-import-resolver-typescript`, so we teach the
 * default node resolver about the `.ts` extension instead of adding a
 * new dependency for it.
 */
const importSettings = {
  "import/resolver": {
    node: { extensions: [".js", ".json", ".ts"] },
  },
};

/**
 * Applies only to `src/**\/*.ts` — the Express/Node API surface. Legacy
 * code here still uses `require()` for a handful of untyped third-party
 * modules (see `.cursor/eslint/README.md` for the delta rationale); we
 * don't want the vendor-recommended "error" severity blocking edits to
 * unrelated lines in those files.
 */
const srcRules = {
  "no-console": "error",
  "@typescript-eslint/no-require-imports": "warn",
  "@typescript-eslint/no-var-requires": "warn",

  // Naming conventions — compliance requirement: "Enforce rules
  // automatically: Use ESLint with @typescript-eslint/naming-convention
  // to detect naming violations." Scoped to src/ only, not tooling
  // configs or tests, so vendor-named exports (e.g. `__esModule`) and
  // third-party interop don't trip it everywhere.
  "@typescript-eslint/naming-convention": [
    "warn",
    { selector: "default", format: ["camelCase"], leadingUnderscore: "allow" },
    { selector: "variable", format: ["camelCase", "UPPER_CASE"], leadingUnderscore: "allow" },
    { selector: "typeLike", format: ["PascalCase"] },
    { selector: "enumMember", format: ["UPPER_CASE", "PascalCase"] },
    {
      selector: "import",
      format: null,
    },
    {
      // Object literal / destructured property keys often mirror external
      // APIs (JSON payloads, third-party response shapes) that aren't ours
      // to rename.
      selector: "objectLiteralProperty",
      format: null,
    },
  ],
};

/**
 * Applies with `recommendedTypeChecked` to non-test `src/**\/*.ts`. Pinned
 * so a future vendor preset change cannot silently drop them.
 */
const typeCheckedRules = {
  "@typescript-eslint/no-floating-promises": "error",
  "@typescript-eslint/no-misused-promises": "error",
  "@typescript-eslint/await-thenable": "error",
};

/**
 * Applies only to `**\/logger.ts` — the one place console output is allowed.
 */
const loggerRules = {
  "no-console": "off",
};

/**
 * Applies only to `**\/*.{jsx,tsx}` — delta from the React/hooks/a11y
 * vendor recommended configs.
 */
const reactRules = {
  "react/react-in-jsx-scope": "off",
  "jsx-a11y/alt-text": "warn",
};

/**
 * Applies only to `**\/*.test.ts` and `vitest.config.*`.
 */
const vitestRules = {
  "vitest/valid-describe-callback": "error",
};

/**
 * `eslint-plugin-boundaries` settings for a profile (`profiles.js` owns the
 * layer names and folders): one element per layer. A layer whose folder does
 * not exist simply matches no file, so nothing crashes. An isolated layer
 * has one folder per unit, captured as `unit`.
 */
function boundariesSettings(profile) {
  return {
    "boundaries/elements": Object.entries(profile.layers).map(
      ([type, folder]) =>
        profile.isolated.includes(type)
          ? { type, pattern: `${folder}/*`, capture: ["unit"] }
          : { type, pattern: folder, partialMatch: false },
    ),
  };
}

/**
 * `boundaries/dependencies` (the plugin's current name; `element-types` is
 * deprecated in v7). Default allow; only the forbidden pairs and, for an
 * isolated layer, imports of a different unit are errors.
 */
function boundariesRules(profile) {
  const policies = profile.forbidden.map(([from, to]) => ({
    from: { element: { type: from } },
    disallow: { to: { element: { type: to } } },
    message: `${from} must not import ${to}`,
  }));
  for (const layer of profile.isolated) {
    policies.push({
      from: { element: { type: layer } },
      disallow: {
        to: {
          element: {
            type: layer,
            captured: { unit: "!{{ from.captured.unit }}" },
          },
        },
      },
      message: `one ${layer} unit must not import another`,
    });
  }
  return {
    "boundaries/dependencies": ["error", { default: "allow", policies }],
  };
}

/**
 * File and folder naming under `src/**` — the ONE place the patterns are
 * defined. Kebab-case base name; any middle extension is allowed
 * (`ignoreMiddleExtensions`), so `.component.ts`, `.service.ts`,
 * `.spec.ts`, `.test.ts` all pass.
 */
const NAMING_PATTERNS = {
  files: { "src/**/*.{ts,html}": "KEBAB_CASE" },
  folders: { "src/**/": "KEBAB_CASE" },
};

/** `warn` not `error` so existing projects are not broken. */
const namingRules = {
  "check-file/filename-naming-convention": [
    "warn",
    NAMING_PATTERNS.files,
    { ignoreMiddleExtensions: true },
  ],
  "check-file/folder-naming-convention": ["warn", NAMING_PATTERNS.folders],
};

/**
 * Explicit, pinned copies of the rules each installed Angular plugin marks
 * `meta.docs.recommended` (the plugins export no `configs`; the preset
 * lives in the uninstalled `angular-eslint` umbrella). No selector/prefix
 * rules: those are project-specific. `.compliance/tests/p1b_naming.test.js`
 * fails if a listed rule no longer exists in the installed plugin.
 */
const angularRules = Object.fromEntries(
  [
    "contextual-lifecycle",
    "no-empty-lifecycle-method",
    "no-input-rename",
    "no-inputs-metadata-property",
    "no-output-native",
    "no-output-on-prefix",
    "no-output-rename",
    "no-outputs-metadata-property",
    "prefer-inject",
    "prefer-on-push-component-change-detection",
    "prefer-standalone",
    "use-pipe-transform-interface",
  ].map((name) => [`@angular-eslint/${name}`, "error"]),
);

/** Same, for `@angular-eslint/eslint-plugin-template` (`**\/*.html`). */
const angularTemplateRules = Object.fromEntries(
  ["banana-in-box", "eqeqeq", "no-negated-async", "prefer-control-flow"].map(
    (name) => [`@angular-eslint/template/${name}`, "error"],
  ),
);

module.exports = {
  baseRules,
  NAMING_PATTERNS,
  namingRules,
  angularRules,
  angularTemplateRules,
  boundariesSettings,
  boundariesRules,
  importSettings,
  srcRules,
  typeCheckedRules,
  loggerRules,
  reactRules,
  vitestRules,
};
