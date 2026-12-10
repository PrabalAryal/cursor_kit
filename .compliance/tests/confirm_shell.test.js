const {
  isAllowlisted,
  isUserExplicitRequest,
  decide,
} = require("../../.cursor/hooks/scripts/lib/confirm_shell");

const permissions = {
  terminalAllowlist: [
    "npx tsc --noEmit",
    "npx eslint",
    "npm test",
    "git status",
  ],
  sensitiveOperations: {
    versionControl: ["git push", "git commit"],
    packageManagement: ["npm install"],
    database: ["psql"],
    deployment: ["kubectl apply"],
  },
  denylist: { patterns: ["rm -rf /"] },
};

describe("confirm_shell", () => {
  it("allows listed verification commands including eslint --fix", () => {
    expect(
      isAllowlisted("npx eslint . --fix", permissions.terminalAllowlist),
    ).toBe(true);
    expect(decide("npx tsc --noEmit", permissions, {}).permission).toBe(
      "allow",
    );
  });

  it("asks before agent-started git push", () => {
    expect(decide("git push origin main", permissions, {}).permission).toBe(
      "ask",
    );
  });

  it("allows a sensitive command the user already typed", () => {
    const payload = { prompt: "please git push origin main" };
    expect(
      decide("git push origin main", permissions, payload).permission,
    ).toBe("allow");
    expect(isUserExplicitRequest(payload, "git push origin main")).toBe(true);
  });

  it("denies hard-blocked patterns even if the user asked", () => {
    expect(
      decide("rm -rf /", permissions, { prompt: "rm -rf /" }).permission,
    ).toBe("deny");
  });
});
