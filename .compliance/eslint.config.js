/**
 * ESLint flat config — Customer API.
 *
 * PREVIOUS POLICY (superseded, kept here for context on why this file
 * changed shape):
 *
 *   "We are not running ESLint plain with a vendor ruleset. Plugins are
 *   installed and registered, then we hand-pick a small set of rules
 *   from each one — we don't inherit a vendor `recommended`/`strict`
 *   preset wholesale."
 *
 * CURRENT POLICY: we now EXTEND each vendor plugin's `recommended` flat
 * config as the baseline (so we get its full, maintained rule set —
 * e.g. `@eslint/js`, `typescript-eslint`, `eslint-plugin-security`,
 * `eslint-plugin-promise`), and layer a small, explicit set of
 * project-specific overrides on top from `.cursor/eslint/project-
 * rules.js`. The rationale is that hand-picking from scratch silently
 * drops protections vendors add over time; overriding a documented
 * delta on top of `recommended` is easier to audit than a bespoke list.
 *
 * See `.cursor/eslint/README.md` for the full delta from vendor
 * defaults, and `.cursor/skills/custom/project-specific-skill/SKILL.md`
 * for how to change this policy. Do NOT duplicate lint rules in
 * `.cursor/rules/*.mdc` — see `compliance-validation` for where policy belongs.
 *
 * Notes on scoping decisions:
 *   - `typescript-eslint` `recommendedTypeChecked` (via `projectService`)
 *     applies to non-test `src/**\/*.ts` only. Without a root
 *     `tsconfig.json` it is replaced by `compliance/type-check-skipped`,
 *     an error on every such file, so a skipped type check never passes.
 *   - React / react-hooks / jsx-a11y recommended configs are scoped to
 *     `**\/*.{jsx,tsx}` only — this is an Express/Node API
 *     (`src/**\/*.ts`), not a React app, so forcing JSX-only rules on
 *     every `.ts` file would be pure noise.
 *   - Angular TS/template rules are explicit pinned lists in
 *     `project-rules.js` (the plugins export no `configs`); selector and
 *     prefix rules are intentionally off. File/folder naming
 *     (`eslint-plugin-check-file`) is `warn`, `src/**` only.
 *   - Vitest plugin rules are scoped to test files and the vitest
 *     config, not the whole repo.
 */

const fs = require("fs");
const path = require("path");
const globals = require("globals");
const js = require("@eslint/js");
const tseslint = require("typescript-eslint");

const reactPlugin = require("eslint-plugin-react");
const reactHooks = require("eslint-plugin-react-hooks");
const jsxA11y = require("eslint-plugin-jsx-a11y");

const angularPlugin = require("@angular-eslint/eslint-plugin");
const checkFilePlugin = require("eslint-plugin-check-file");
const angularTemplatePlugin = require("@angular-eslint/eslint-plugin-template");
const angularTemplateParser = require("@angular-eslint/template-parser");

const importPlugin = require("eslint-plugin-import");
const boundariesPlugin = require("eslint-plugin-boundaries");
const nodePlugin = require("eslint-plugin-node");
const securityPlugin = require("eslint-plugin-security");
const promisePlugin = require("eslint-plugin-promise");
const vitestPlugin = require("eslint-plugin-vitest");

const projectRules = require("../.cursor/eslint/project-rules.js");
const { loadProfile } = require("../.cursor/eslint/profiles.js");

// This file lives in `.compliance/` and is run with `eslint -c` from the project
// root. File patterns below are relative to the working directory, which is the
// project root; `__dirname` would point at `.compliance/` and is never used.
const root = process.cwd();

// Throws on an unknown profile value; a missing compliance.profile.json is "generic".
const profile = loadProfile(root);
const hasLayers = Object.keys(profile.layers).length > 0;

const TYPED_FILES = ["src/**/*.ts"];
const TYPED_IGNORES = ["src/**/*.test.ts", "src/**/*.spec.ts"];

const typeCheckSkippedPlugin = {
  rules: {
    "type-check-skipped": {
      meta: { type: "problem", schema: [] },
      create: (context) => ({
        Program: (node) =>
          context.report({
            node,
            message: "type-checked lint skipped: tsconfig.json not found",
          }),
      }),
    },
  },
};

const typeCheckedConfigs = fs.existsSync(path.join(root, "tsconfig.json"))
  ? [
      ...tseslint.configs.recommendedTypeChecked.map((config) => ({
        ...config,
        files: TYPED_FILES,
        ignores: TYPED_IGNORES,
      })),
      {
        files: TYPED_FILES,
        ignores: TYPED_IGNORES,
        languageOptions: {
          parserOptions: { projectService: true, tsconfigRootDir: root },
        },
        rules: projectRules.typeCheckedRules,
      },
    ]
  : [
      {
        files: TYPED_FILES,
        ignores: TYPED_IGNORES,
        plugins: { compliance: typeCheckSkippedPlugin },
        rules: { "compliance/type-check-skipped": "error" },
      },
    ];

module.exports = [
  // ---- Ignores ---------------------------------------------------------
  {
    ignores: [".cursor/hooks/**", "node_modules/**", "build/**"],
  },

  // ---- Vendor `recommended` baselines (global) --------------------------
  js.configs.recommended,
  ...tseslint.configs.recommended,
  securityPlugin.configs.recommended,
  promisePlugin.configs["flat/recommended"],

  // ---- Shared language options / extra plugin registration -------------
  {
    files: ["**/*.{js,ts,tsx,jsx}"],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    plugins: {
      import: importPlugin,
      node: nodePlugin,
    },
    settings: {
      ...projectRules.importSettings,
    },
    rules: projectRules.baseRules,
  },

  // ---- Express/Node API source overrides --------------------------------
  {
    files: ["src/**/*.ts"],
    rules: projectRules.srcRules,
  },
  ...typeCheckedConfigs,

  // ---- Angular TS rules (angular profile only) ---------------------------
  ...(profile.angular
    ? [
        {
          files: ["src/**/*.ts"],
          plugins: { "@angular-eslint": angularPlugin },
          rules: projectRules.angularRules,
        },
      ]
    : []),

  // ---- File/folder naming (profiles with naming on; src only) ------------
  ...(profile.naming
    ? [
        {
          files: ["src/**/*.{ts,html}"],
          plugins: { "check-file": checkFilePlugin },
          rules: projectRules.namingRules,
        },
      ]
    : []),

  // ---- Layer boundaries (profiles with layers; none for generic) ---------
  ...(hasLayers
    ? [
        {
          files: ["src/**/*.{ts,js}"],
          plugins: { boundaries: boundariesPlugin },
          settings: {
            ...projectRules.importSettings,
            ...projectRules.boundariesSettings(profile),
            // Anchor layer paths to the project root (the working directory).
            "boundaries/root-path": root,
          },
          rules: projectRules.boundariesRules(profile),
        },
      ]
    : []),
  {
    files: ["**/logger.ts"],
    rules: projectRules.loggerRules,
  },

  // ---- Root-level CommonJS tooling/config files --------------------------
  // `.compliance/eslint.config.js` itself and its companion project-rules module are
  // plain Node CommonJS, not part of the compiled `src/**` TypeScript
  // output — `require()` is intentional here, not a style slip.
  {
    files: [
      "*.config.js",
      ".compliance/*.config.js",
      ".compliance/tests/**/*.js",
      "tests/**/*.js",
      ".cursor/eslint/**/*.js",
    ],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-var-requires": "off",
    },
  },

  // ---- React / react-hooks / jsx-a11y — SCOPED to jsx/tsx only ----------
  {
    files: ["**/*.{jsx,tsx}"],
    plugins: {
      react: reactPlugin,
      "react-hooks": reactHooks,
      "jsx-a11y": jsxA11y,
    },
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      ...reactPlugin.configs.flat.recommended.rules,
      ...reactHooks.configs["recommended-latest"].rules,
      ...jsxA11y.configs.recommended.rules,
      ...projectRules.reactRules,
    },
  },

  // ---- Vitest — scoped to test files and the vitest config --------------
  {
    files: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/*.test.js",
      "vitest.config.*",
      ".compliance/vitest.config.*",
    ],
    plugins: { vitest: vitestPlugin },
    languageOptions: {
      globals: {
        ...globals.node,
        describe: "readonly",
        it: "readonly",
        expect: "readonly",
      },
    },
    rules: {
      ...vitestPlugin.configs.recommended.rules,
      ...projectRules.vitestRules,
    },
  },

  // ---- Angular templates (angular profile only) -------------------------
  ...(profile.angular
    ? [
        {
          files: ["**/*.html"],
          languageOptions: {
            parser: angularTemplateParser,
          },
          plugins: { "@angular-eslint/template": angularTemplatePlugin },
          rules: projectRules.angularTemplateRules,
        },
      ]
    : []),
];
