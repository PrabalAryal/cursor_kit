/**
 * Architecture rules — compliance requirement: "Enforce module boundaries
 * and dependency rules", "Prevent circular dependencies", "Separate
 * controllers, services, repositories, and integrations."
 *
 * This kit ships with no `src/` tree yet, so the layer rules below encode
 * the target architecture (adjust the `path` globs once real folders
 * exist) and the circular-dependency rule is active immediately. Run with
 * `npm run depcruise`; wired into `.cursor/hooks/dependency_graph_check.js`
 * and `.github/workflows/compliance.yml` so it runs on every TS/JS change
 * and in CI.
 */
const { loadProfile } = require("../.cursor/eslint/profiles.js");

// Layer paths come from `.cursor/eslint/profiles.js` (profile in
// .compliance/compliance.profile.json); generic has no layers, so no layer rules.
// Run from the project root: the working directory is the project root, not
// the folder of this file.
const profile = loadProfile(process.cwd());
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const layerPath = (layer) => `^${escapeRegex(profile.layers[layer])}/`;
const layerRules = [
  ...profile.forbidden.map(([from, to]) => ({
    name: `${from}-no-${to}-import`,
    severity: "error",
    comment: `${from} must not import ${to} (profile: ${profile.name}).`,
    from: { path: layerPath(from) },
    to: { path: layerPath(to) },
  })),
  // One unit per folder: `$1` is the importing unit; any other unit is forbidden.
  ...profile.isolated.map((layer) => ({
    name: `${layer}-no-cross-import`,
    severity: "error",
    comment: `One ${layer} unit must not import another (profile: ${profile.name}).`,
    from: { path: `${layerPath(layer)}([^/]+)/` },
    to: {
      path: `${layerPath(layer)}[^/]+/`,
      pathNot: `${layerPath(layer)}$1/`,
    },
  })),
];

module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment:
        "Circular dependencies make modules impossible to reason about or test in isolation.",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-orphans",
      severity: "warn",
      comment: "Unreferenced files are dead weight or a wiring mistake.",
      from: { orphan: true, pathNot: ["\\.test\\.(ts|js)$", "\\.config\\.(ts|js|cjs)$"] },
      to: {},
    },
    ...layerRules,
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["require", "node", "default"] },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
