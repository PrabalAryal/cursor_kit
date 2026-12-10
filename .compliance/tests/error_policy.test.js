const {
  classifyEslintJson,
  formatQualityFollowup,
} = require("../../.cursor/hooks/scripts/lib/error_policy");

describe("error_policy", () => {
  it("splits remaining eslint findings into confirm vs explain", () => {
    const classified = classifyEslintJson(
      JSON.stringify([
        {
          filePath: "src/a.ts",
          messages: [
            {
              line: 1,
              column: 1,
              ruleId: "eqeqeq",
              message: "Expected ===",
              fix: { range: [0, 2], text: "===" },
            },
            {
              line: 2,
              column: 1,
              ruleId: "no-undef",
              message: "'foo' is not defined",
            },
          ],
        },
      ]),
    );
    expect(classified.confirm).toHaveLength(1);
    expect(classified.explain).toHaveLength(1);
    const followup = formatQualityFollowup(classified);
    expect(followup).toMatch(/need confirmation/i);
    expect(followup).toMatch(/Non-fixable/i);
  });
});
