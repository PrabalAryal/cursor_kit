---
name: security-check
description: Use for auth, payments, migrations, new/updated dependencies, or suspected secrets. Skip when hooks already blocked the issue.
---

# Security check

Secrets stay in env/config already used by this repo. Don't invent a
store. Don't disable auth, CORS, TLS, or validation to unblock yourself.

SQL and shell: parameterized queries; no string-built commands. Review
destructive SQL and schema migrations for rollback before applying.

New dependencies: check advisories (`npm audit` / equivalent), license,
and whether an existing package already covers it. Don't `npm audit fix`
without asking.

Escalate auth/payment/migration design to `.cursor/agents/security-auditor.md`.
