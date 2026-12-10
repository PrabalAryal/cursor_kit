const {
  findSecrets,
  findRawSql,
  findCommandInjection,
  findInsecureDeserialization,
  findDestructiveSql,
  redactSensitive,
  isDatabaseCommand,
  isDeployCommand,
} = require("../../.cursor/hooks/scripts/lib/patterns");

describe("patterns", () => {
  it("flags hardcoded secrets", () => {
    expect(findSecrets('api_key = "abcd1234"').length).toBeGreaterThan(0);
  });

  it("flags concatenated SQL", () => {
    expect(
      findRawSql("SELECT * FROM users WHERE id='\" + userId").length,
    ).toBeGreaterThan(0);
  });

  it("flags command injection", () => {
    expect(findCommandInjection("exec(`ls ${user}` )").length).toBeGreaterThan(
      0,
    );
  });

  it("flags insecure deserialization", () => {
    expect(
      findInsecureDeserialization("JSON.parse(req.body)").length,
    ).toBeGreaterThan(0);
  });

  it("flags unscoped DELETE as destructive SQL", () => {
    expect(findDestructiveSql("DELETE FROM users;").length).toBeGreaterThan(0);
  });

  it("redacts secret values in output", () => {
    const out = redactSensitive("password = 'hunter2secret'");
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("hunter2secret");
  });

  it("detects database and deploy shell commands", () => {
    expect(isDatabaseCommand("psql -c 'DROP TABLE x'")).toBe(true);
    expect(isDeployCommand("kubectl apply -f deploy.yml")).toBe(true);
  });
});
