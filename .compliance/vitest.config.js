const { defineConfig } = require("vitest/config");
const {
  EXCLUDED_SUFFIXES,
} = require("../.cursor/hooks/scripts/lib/test_scope");

// Run with `vitest --config .compliance/vitest.config.js` from the project root.
// Two projects: "project" is the host project's own tests, "kit" is the kit's
// self-tests. `--project project` / `--project kit` selects one.
module.exports = defineConfig({
  // The working directory is the project root; never the folder of this file.
  root: process.cwd(),
  test: {
    environment: "node",
    globals: true,
    passWithNoTests: false,
    projects: [
      {
        extends: true,
        test: {
          name: "project",
          include: [
            "tests/**/*.test.js",
            "src/**/*.test.ts",
            "src/**/*.spec.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "kit",
          include: [".compliance/tests/**/*.test.js"],
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // One definition: the same suffixes that exempt a file from needing a test.
      exclude: [
        ...EXCLUDED_SUFFIXES.map((suffix) => `src/**/*.${suffix}.ts`),
        "src/**/*.spec.ts",
        "src/**/*.test.ts",
        "src/**/*.d.ts",
      ],
      reporter: ["text-summary", "json-summary"],
    },
  },
});
