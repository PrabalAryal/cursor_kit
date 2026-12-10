const {
  isProtectedFrameworkPath,
  hasFrameworkApproval,
} = require("../../.cursor/hooks/scripts/lib/framework_paths");

describe("framework_paths", () => {
  it("protects global rules, hooks, and permissions", () => {
    expect(isProtectedFrameworkPath(".cursor/permissions.json")).toBe(true);
    expect(
      isProtectedFrameworkPath(".cursor/hooks/scripts/approval-check.js"),
    ).toBe(true);
    expect(
      isProtectedFrameworkPath(".cursor/rules/global/standity-rules.mdc"),
    ).toBe(true);
    expect(isProtectedFrameworkPath("src/index.ts")).toBe(false);
  });

  it("accepts an explicit framework-edit approval", () => {
    expect(hasFrameworkApproval({ COMPLIANCE_FRAMEWORK_OK: "1" }, "")).toBe(
      true,
    );
    expect(hasFrameworkApproval({}, "Framework-Edit: approved")).toBe(true);
    expect(hasFrameworkApproval({}, "regular message")).toBe(false);
  });
});
