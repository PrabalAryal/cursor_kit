const path = require("path");
const { findTool } = require("../../.cursor/hooks/scripts/lib/tool_bins");

const ROOT = path.resolve(__dirname, "../..");

describe("tool_bins", () => {
  it("finds npm-installed eslint, prettier, tsc, vitest, and depcruise", () => {
    expect(findTool(ROOT, "eslint")).toMatch(/eslint/);
    expect(findTool(ROOT, "prettier")).toMatch(/prettier/);
    expect(findTool(ROOT, "tsc")).toMatch(/tsc/);
    expect(findTool(ROOT, "vitest")).toMatch(/vitest/);
    expect(findTool(ROOT, "depcruise")).toMatch(/depcruise/);
  });
});
