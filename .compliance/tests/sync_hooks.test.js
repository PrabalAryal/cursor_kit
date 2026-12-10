const {
  hookNameFromCommand,
} = require("../../.cursor/hooks/scripts/lib/sync_hooks");

describe("sync_hooks", () => {
  it("reads the hook name from the registered command", () => {
    expect(
      hookNameFromCommand("node .cursor/hooks/scripts/approval-check.js"),
    ).toBe("approval-check");
  });
});
