# 🛡️ Security Testing Framework

This document describes the security testing infrastructure for the Social Media CMS platform.

> ## ⚠️ Status — read before running anything here
>
> **Most of the `security/tests` suite described below does not execute, and
> cannot pass.** Its 7 suites target an `/api/*` prefix the application never
> registers, so every `before` hook 404s and every test skips. The run is
> measured identically with Postgres up and with Postgres down: of 65 tests,
> only 3 pass, 6 fail and 56 skip. The 5 `pnpm test:*-security` scripts that
> used to invoke it exited 0 over that, and were **deleted** for exactly that
> reason.
>
> - Disposition of the suite is tracked as **SMELL-83** by
>   [the plan row N-TEST-1](../product/plan/cross-cutting.md);
>   the in-tree warning is [`security/tests/README.md`](../../security/tests/README.md).
> - Sections 1–4 below (§"Security Test Categories") describe **intent**, not
>   verified behaviour. Nothing in them has ever been observed to run green.
> - The checks that DO run today, and the gate that runs each one, are in
>   §"Where each check runs" — that table is the live one.
>
> Do not restore the deleted scripts, and do not wire the suite into a job,
> without reading SMELL-83 first: a naive wiring lands either a permanently-red
> required job or a green one with 56 of 65 tests skipped.

## 📁 Directory Structure

```
security/
└── tests/                                          # ⚠️ VACUOUS — see SMELL-83 + tests/README.md
    ├── README.md                                   # Why this suite must not be wired yet
    ├── auth-security.test.ts
    ├── api-security.injection.test.ts
    ├── api-security.validation-auth.test.ts
    ├── injection-tests.sql-nosql.test.ts
    ├── injection-tests.xss-command.test.ts
    ├── injection-tests.ldap-xml-template-header.test.ts
    ├── injection-tests.test-helpers.ts             # Shared (broken) bootstrap
    └── infrastructure-security.test.ts
```

`security/config/security-policies.json` and `security/zap/zap-config.conf`,
which no script or workflow read, were deleted on 2026-10-10.

## 🔧 Quick Start

### Where each check runs

Every security check below runs in a CI gate. The two local scan scripts that
repeated them, `security/scripts/security-scan.sh` and
`security/scripts/vulnerability-report.ts`, were removed on 2026-10-10, with
their two `apps/api` entry scripts and the four single-suite scripts they
called (`test:auth`, `test:rbac`, `test:security`, `test:mfa`). Two checks they
ran have no gate: see [Not covered by a gate](#not-covered-by-a-gate).

"PR, main" means every pull request and every push to `main`. Gate paths are
under `.github/workflows/`.

| Check                                  | CI gate: file, job › step                                                                                                                                                               | Runs on                   | Run it locally                                                                                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| ESLint                                 | `ci.yml:79`, Lint and Format Check › Run ESLint                                                                                                                                         | PR, main                  | `pnpm lint`                                                                                                        |
| Type check                             | `ci.yml:82`, Lint and Format Check › TypeScript type check (full monorepo)                                                                                                              | PR, main                  | `pnpm typecheck`                                                                                                   |
| Semgrep                                | `audit.yml:92`, Semgrep CE (SAST) › Run Semgrep                                                                                                                                         | PR, main                  | the step's `semgrep scan` command                                                                                  |
| CodeQL                                 | `security-testing.yml:77`, CodeQL (typescript, javascript) › Perform CodeQL analysis                                                                                                    | PR, main, nightly         | —                                                                                                                  |
| Dependency advisories                  | `ci.yml:693`, Security Audit › Run security audit; `production-ci.yml:38`, Security Audit › Audit dependencies                                                                          | PR, main                  | `pnpm audit --audit-level moderate --json`                                                                         |
| Container images (Trivy)               | `production-ci.yml:530`, Container Security › Run Trivy vulnerability scanner, for api, workers, admin and client                                                                       | PR, main                  | [Container images](#container-images)                                                                              |
| Node runtime in the images             | `production-ci.yml:763`, Node Runtime Advisory › Node runtime advisory, for api, workers, admin and client                                                                              | PR, main                  | [Container images](#container-images)                                                                              |
| Security headers                       | `ci.yml:172`, Test Suite (shard N) › Run API tests (shard, blob reporter), which collects `tests/unit/securityHeaders.test.ts`; on a running API, the ZAP scan below                    | PR, main                  | `pnpm --filter @apps/api exec vitest run tests/unit/securityHeaders.test.ts`                                       |
| SQL injection and XSS                  | `ci.yml:550`, Integration Tests › Run integration tests (live tier): the cases of `tests/security.live.test.ts`                                                                         | PR, main                  | [The security suites](#the-security-suites)                                                                        |
| OWASP ZAP API scan                     | `security-testing.yml:171`, OWASP ZAP DAST › Run OWASP ZAP API scan, judged by `.zap/rules.tsv`                                                                                         | nightly 03:00 UTC, manual | —                                                                                                                  |
| Auth, RBAC, MFA and security suites    | `ci.yml:435`, Integration Tests › (services tier), `TIER=pr-integration`; `ci.yml:550` › (live tier), `TIER=live-integration`                                                           | PR, main                  | [The security suites](#the-security-suites)                                                                        |
| Secrets in committed files             | `audit.yml:173`, gitleaks (secrets) › Scan the PR's commits, and `audit.yml:251` › Scan the history; `audit.yml:302`, secretlint (rule-based secrets) › Run secretlint                  | PR, main                  | `pnpm secret:scan`                                                                                                 |
| gitleaks finds the keys planted for it | `audit.yml:171`, gitleaks (secrets) › Prove that gitleaks finds planted keys                                                                                                            | PR, main                  | `node scripts/testing/gitleaks-allowlist-probe.mjs`                                                                |
| Credentials that still work            | `audit.yml:821`, TruffleHog (PR commits) › Scan the PR's commits for working credentials; `audit.yml:851`, TruffleHog (nightly verification) › Scan the history for working credentials | PR, nightly 03:00 UTC     | `node scripts/testing/verified-secrets-gate.mjs`, with `--since <base commit>` for a pull request, in a full clone |

#### The security suites

`apps/api/scripts/run-tests.sh` collects the four suites by their suffixes: its
services tier runs `tests/auth.integration.test.ts`,
`tests/mfa.integration.test.ts` and `tests/rbac.integration.test.ts`, and its live
tier, which runs when `TIER` is unset or `live-integration`, runs
`tests/security.live.test.ts`. The auth, RBAC and MFA suites call the services
against the test database; the security suite sends requests to the API on
`http://localhost:3000`.

```bash
# From the repository root: Postgres and Redis up, the test environment exported
pnpm db:up
set -a; . ./.env.test; set +a

# Both tiers, the four suites included. The live tier also needs the API and the
# workers running (pnpm --filter @apps/api dev:test, pnpm --filter @apps/workers
# dev:test) and the addresses it probes before each live file exported:
export TEST_API_URL=http://localhost:3000
export TEST_WORKERS_READY_URL=http://localhost:3300/health/ready
pnpm --filter @apps/api test:integration

# One suite, from apps/api
cd apps/api
NODE_ENV=test node --conditions development --import tsx --test --test-force-exit tests/auth.integration.test.ts

# The same suite through the runner, with the services tier's guards
bash scripts/run-tests.sh tests/auth.integration.test.ts

# The rate-limit suites run in the Vitest collector: httpRateLimitPreHandler.test.ts drives
# the limiter the API registers (rule matching, keying, headers, the 429), and
# httpRateLimitRuleCoverage.test.ts holds every rule to a registered route. The `test`
# script is `vitest run`, so the path is a filter that selects both files
pnpm --filter @apps/api test tests/unit/security/httpRateLimit
```

#### Container images

The gate builds each image from `apps/<service>/Dockerfile` at the repository
root and fails on a CRITICAL or HIGH finding that `.trivyignore` does not list:

```bash
docker build -f apps/api/Dockerfile -t local/api:scan .
trivy image --severity CRITICAL,HIGH --exit-code 1 --ignorefile .trivyignore local/api:scan
```

Each leg runs Trivy twice more, after the gate, and neither run can fail the
job. The step "Trivy findings of every severity, fixed or not (log only, never
gates)" prints a table of every finding of the image that `.trivyignore` does not
suppress, at every severity and with or without a published fix, into the leg's
log: that log is where a finding with no fix is read. Of a finding `.trivyignore`
suppresses, Trivy prints no row, only one line saying that some were suppressed.
The step "Trivy SARIF for code scanning (never gates)" writes the
scan, at every severity but only the findings with a published fix
(`ignore-unfixed`), as a SARIF report and hands it to
`Container Security Report (<service>)`, which uploads it to code scanning. No
ruleset requires that job, so an upload that fails is red there and decides
nothing in `Container Security`. A leg of that job also goes red when its scan
handed over no report: the build failed before the scan, or the hand-over
itself failed.

The three scan steps install Trivy through the action, so each downloads the
Trivy binary from Trivy's GitHub release, and no ref caches it. Trivy's database is
cached the way every cache of the repository is: `main` saves it and every other
ref restores what `main` saved
([CI_CACHE_INTEGRITY_AUDIT.md](../reports/CI_CACHE_INTEGRITY_AUDIT.md),
section 6).

Trivy reads the image's Debian packages and each module's `package.json`, never
the `node` executable the distroless base ships without a package record. Each
leg of `Container Security` reports the Node version its image's executable
prints, and the `Node Runtime Advisory` job runs
`scripts/testing/node-runtime-advisory-gate.mjs` on the four versions: it fails
when Node's release index lists a later release of the same major line marked
as a security release, or when the index cannot be read, and it names an image
whose leg reported no version as not checked. It is skipped when
`Container Security` was skipped, since no image was built. No ruleset requires
that job and no other job needs it, so its red blocks no merge, no scan and no
push, and every run judges the images again. It exists for two cases the team
cannot repair at once: the index is unreachable after three attempts, or Node has
published a security release of the images' line that their distroless base does
not ship yet, which it followed by about two days for v26.13.1 (dated
2026-11-10 by the index; the digest the images took for it, `80631bd2`, was uploaded on
2026-11-12). In the first case, re-run
the job once nodejs.org answers; in the second, raise the build stage to the
release and wait for, or pin, the distroless digest that ships it, by the
procedure of [base-images.md](../deployment/base-images.md) (§"How to extend",
items 2 and 3). Its other red cases are the team's to repair: an image not
checked, whose leg's log says why no version came; a version the gate
refuses as not a stable vX.Y.Z, which points at the image's Node base; and a
failure of the gate itself, code 4, whose lines carry the error and its trace
and point at the gate's script.

```bash
NODE_VERSION="$(docker run --rm --entrypoint /nodejs/bin/node local/api:scan --version)"
node scripts/testing/node-runtime-advisory-gate.mjs --version "$NODE_VERSION"
```

#### Not covered by a gate

- **License allowlist.** `security-scan.sh` judged every installed package's
  SPDX expression against an allowlist (MIT, Apache-2.0, BSD-2-Clause,
  BSD-3-Clause, ISC, 0BSD). No workflow runs `pnpm licenses`, and
  `pnpm licenses list` prints the licenses without judging them.
- **Dockerfile rules.** `vulnerability-report.ts` flagged a stage running as
  root, a `FROM` on `:latest` and an `ADD`. No workflow lints a Dockerfile. The
  four Dockerfiles meet all three today: each production stage sets
  `USER nonroot`, no `FROM` uses `:latest` and none uses `ADD`.

> **Deleted, do not use:** `test:auth-security`, `test:api-security`,
> `test:injection-security`, `test:infrastructure-security`,
> `test:security-comprehensive`. They were the only invokers of the vacuous
> `security/tests` suite and exited 0 without running it. See SMELL-83.

## 🛡️ Security Test Categories

> **These four sections describe the `security/tests` suite, which does not
> run.** Read them as the suite's stated intent — a specification of what a
> rewrite would need to cover — not as coverage the repo has. See the status
> banner at the top and SMELL-83.

### 1. Authentication Security Tests (`auth-security.test.ts`)

**Purpose**: Validate authentication mechanisms and prevent unauthorized access

**Test Coverage**:

- Password security policy enforcement
- Authentication bypass attempts (SQL injection, timing attacks)
- Account lockout protection and progressive delays
- Session security (JWT validation, session fixation prevention)
- Rate limiting on authentication endpoints
- Password reset security (token security, user enumeration prevention)
- Privilege escalation prevention
- Input validation and sanitization

**Key Tests**:

```typescript
// Example test cases
- Password strength requirements
- SQL injection in login forms
- Timing attack prevention
- Account lockout after failed attempts
- JWT token tampering detection
- Session security validation
```

### 2. API Security Tests (`api-security.injection.test.ts`, `api-security.validation-auth.test.ts`)

**Purpose**: Comprehensive API vulnerability testing and security control validation

**Test Coverage**:

- SQL injection prevention across all endpoints
- NoSQL injection attack prevention
- Cross-Site Scripting (XSS) prevention
- Command injection prevention
- LDAP injection prevention
- XML External Entity (XXE) attack prevention
- JSON injection and prototype pollution prevention
- Server-Side Request Forgery (SSRF) prevention
- Rate limiting and DDoS protection
- Input validation and data type enforcement
- Authorization security (RBAC testing)

**OWASP Top 10 — categories this suite was written to address**:

The ticks this list used to carry asserted verified coverage. They are removed:
the suite has never produced a green assertion against any of these categories,
so a tick here would be a claim no run supports. Treat the list as scope-of-
intent for the SMELL-83 rewrite.

- A01:2021 – Broken Access Control
- A02:2021 – Cryptographic Failures
- A03:2021 – Injection
- A04:2021 – Insecure Design
- A05:2021 – Security Misconfiguration
- A06:2021 – Vulnerable Components
- A07:2021 – Identification and Authentication Failures
- A08:2021 – Software and Data Integrity Failures
- A09:2021 – Security Logging and Monitoring Failures
- A10:2021 – Server-Side Request Forgery

### 3. Injection Attack Tests (`injection-tests.sql-nosql`, `.xss-command`, `.ldap-xml-template-header`)

**Purpose**: Comprehensive testing for all types of injection vulnerabilities

**Test Coverage**:

- **SQL Injection**: Classic, Union-based, Boolean-based, Time-based, Error-based attacks
- **NoSQL Injection**: MongoDB operators, Function injection, Type confusion
- **XSS Prevention**: Reflected, Stored, DOM-based XSS attacks
- **Command Injection**: System command execution, File operations
- **LDAP Injection**: Directory traversal, Filter manipulation
- **XML Injection**: XXE attacks, Billion laughs attack
- **Template Injection**: Various template engines (Jinja2, Twig, etc.)
- **Header Injection**: HTTP response splitting, CRLF injection

**Attack Vectors Tested**:

```typescript
// SQL Injection Examples
"' OR '1'='1";
"'; DROP TABLE users; --";
"' UNION SELECT * FROM sensitive_data --";

// XSS Examples
"<script>alert('xss')</script>";
"javascript:alert('xss')";
"<img src=x onerror=alert('xss')>";

// Command Injection Examples
"; ls -la";
"| whoami";
"$(cat /etc/passwd)";
```

### 4. Infrastructure Security Tests (`infrastructure-security.test.ts`)

**Purpose**: Validate infrastructure security controls and configurations

**Test Coverage**:

- **Security Headers**: CSP, HSTS, X-Frame-Options, X-Content-Type-Options
- **CORS Security**: asserts only that `Access-Control-Allow-Origin` never echoes an attacker's origin, on a request and on a preflight; no collector runs this suite (its ledger row has no collector). That the API sends no CORS header at all is held by `apps/api/tests/unit/security/noCorsHeaders.test.ts`, with the cases of `securityHeaders.test.ts` beside it
- **TLS/Transport Security**: Certificate validation, Cipher strength
- **Information Disclosure**: Error message sanitization, Version hiding
- **File Upload Security**: Type validation, Size limits, Path sanitization
- **Rate Limiting**: Global and endpoint-specific limits
- **Session Security**: Cookie security attributes, Session ID generation
- **Environment Security**: Secret exposure prevention
- **API Versioning**: Version negotiation security
- **Logging Security**: Sensitive data exclusion, Log injection prevention

## 📊 Security Automation Pipeline

### GitHub Actions Workflows

> The list below predates the current workflows and names tools that do not
> run here: SonarQube, Snyk, Grype, a license check and a
> `container-security.yml`. The gates that run are the table in §"Where each
> check runs".

#### 1. Security Testing (`security-testing.yml`)

- **SAST (Static Application Security Testing)**
  - CodeQL analysis for TypeScript/JavaScript
  - SonarQube security analysis
  - ESLint security rule enforcement

- **Dependency Scanning**
  - NPM audit for vulnerable packages
  - Snyk vulnerability scanning
  - License compliance checking

- **Container Security**
  - Trivy vulnerability scanning
  - Grype security analysis
  - Container best practices validation

- **DAST (Dynamic Application Security Testing)**
  - OWASP ZAP full security scan
  - API security testing
  - Authenticated endpoint scanning

- **Authentication, RBAC, input validation and MFA suites** are not a job of this
  workflow: `tests/auth.integration.test.ts`, `tests/rbac.integration.test.ts`,
  `tests/security.live.test.ts` and `tests/mfa.integration.test.ts` run in the
  node:test tiers of `apps/api/scripts/run-tests.sh` (the Integration Tests job
  of `ci.yml`), and the rate-limit suites,
  `apps/api/tests/unit/security/httpRateLimitPreHandler.test.ts` and
  `apps/api/tests/unit/security/httpRateLimitRuleCoverage.test.ts`, run in the
  Vitest shards

#### 2. Container Security (`container-security.yml`)

- Multi-service container scanning
- Dockerfile security analysis
- Runtime security validation
- Policy enforcement with OPA

## 🔍 OWASP ZAP Integration

### Configuration

The OWASP ZAP DAST job (`security-testing.yml:171`) runs ZAP's API scan,
`zaproxy/action-api-scan` at the commit of its release v0.10.0, against the API
the job starts at `http://localhost:3000`. Before it starts the API, the job
writes the API's OpenAPI document into its workspace with
`pnpm --filter @apps/api dump:openapi <absolute path>`, and the scan sends requests to every route the document lists;
`-O http://localhost:3000` names the host, because the document's only server is
the relative `/`. The scan sends no credentials, so on a route behind
authentication it reaches the refusal and no further.

The versioned rules file `.zap/rules.tsv` sets the level of each rule's alerts.
An alert of risk Low, Medium or High turns the job red unless the file sets its
rule to IGNORE or INFO: a rule the file does not name keeps ZAP's default level,
WARN, and the job fails on a WARN as on a FAIL. So a rule stops failing the job
only through a line that names its exact id and gives the reason, written after
its alert was read; a finding of the API is fixed in the API. An alert of risk
Informational is not judged: the API scan drops it before any level of the file
applies (the function `zap_get_alerts` of `docker/zap_common.py` in
zaproxy/zaproxy).

The file reaches ZAP only while it holds at least one IGNORE line: the action's
function `run` (`index.js` of zaproxy/action-api-scan v0.10.0) passes it with
`-c` only when `processLineByLine` of `@zaproxy/actions-common-scans`, which
keeps the ids of the IGNORE lines and nothing else, returns one. Given the file,
ZAP runs every active scan rule under its Default Policy rather than its
API-Minimal policy, and does not run an active rule set to IGNORE (the function
`main` of `docker/zap-api-scan.py` in zaproxy/zaproxy); without it, ZAP reads
none of the file's levels and runs API-Minimal. The ZAP scripts are cited by
function because the action runs ZAP's `stable` image, a tag that moves with each
release.

The file sets two rules aside, each by IGNORE after its alert was read:

- **90005**: its alert reports headers missing from the scanner's own requests.
  Its alerts are Informational, so the line changes no verdict. It is one of the
  file's two IGNORE lines, and the action drops the file, and every level the file
  holds, only when neither is left.
- **10106**, HTTP Only Site (risk Medium): the job scans the API on the runner's
  loopback over plain HTTP, and the API process listens there with no TLS
  (`createServer` of `apps/api/src/index.ts` hands Fastify no `https` option), so
  the alert reads the address the job scans. The line lowers the rule for every
  scan that reads the file, whatever address it scans.

The file also says why 10049, whose alerts are Informational too, has no line.
The action opens no issue (`allow_issue_writing: false`): the red job is the
report, and the scan's reports are attached to the run as the `zap_scan`
artifact.

The first run of the scan, run 47052284657 on 2026-12-03, wrote a document of 419
paths; ZAP imported 556 URLs and scanned 3,738, and the job ended red on two
alerts of risk Low or higher: HTTP Only Site [10106] on `GET /`, set aside above,
and a server error [100000] on `GET /health/detailed`, which answered 503. Every
other alert of its report was Informational. The route `GET /` left the API in
#1187.

The cause of the 503 is inferred from the code and the run's log, not observed.
The log shows `GET /health/ready` and `GET /health/detailed` arriving one
millisecond apart and the message "Redis connection failed", which the Redis
health checker gives every failure; the error's own text is not in the log. The
code shows that both routes run that checker on one client, and that the checker
named its test key by the millisecond read after its PING: two checks whose key
fell in the same millisecond shared one key, so one check's delete could land
before the other's read, which then failed and reported Redis unhealthy.
`apps/api/tests/unit/health/redisHealthChecker.test.ts` runs that interleaving,
on one client and on two. The checker writes a key of its own for each check
(`packages/monitoring/health-checks/src/checkers/redis.ts`), and no line sets the
server error aside: an error the API answers is fixed in the API.

The rules file and the step's inputs are the scan's whole configuration: it has
no login script, no session handling and no scan policy file of its own.

## 📈 Security Metrics & Reporting

### Vulnerability Severity Levels

| Severity | Max Allowed | Action           |
| -------- | ----------- | ---------------- |
| Critical | 0           | Block deployment |
| High     | 0           | Require approval |
| Medium   | 5           | Warning          |
| Low      | 20          | Informational    |

### Compliance Tracking

- **GDPR**: Data protection and privacy validation
- **CCPA**: Consumer privacy rights verification
- **SOC 2**: Security controls implementation
- **OWASP Top 10**: Comprehensive vulnerability prevention

### Security Reports

Automated reports include:

- Vulnerability summary with CVSS scoring
- Remediation guidance and priority
- Compliance status dashboard
- Trend analysis and metrics
- Executive summary for stakeholders

## 🚀 Integration with CI/CD

### Quality Gates

Security tests are integrated as quality gates:

1. **Pre-commit**: Basic security linting
2. **PR Validation**: Comprehensive security testing
3. **Merge Requirements**: Zero critical vulnerabilities
4. **Deployment Gates**: Security approval required
5. **Post-deployment**: Continuous monitoring

### Failure Handling

- **Critical/High**: Block deployment, notify security team
- **Medium**: Require review and approval
- **Low**: Allow with tracking

### Notifications

- Slack alerts for security failures
- GitHub Security tab integration
- Email notifications for critical issues
- Dashboard updates and metrics

## 🔧 Configuration

### Environment Variables

Required environment variables:

```bash
# Database
DATABASE_URL=postgresql://...
REDIS_URL=redis://...

# Authentication
JWT_ACCESS_SECRET=your-jwt-access-secret
PLATFORM_ENCRYPTION_KEY=your-platform-encryption-key

# External Services
SNYK_TOKEN=your-snyk-token
SONAR_TOKEN=your-sonar-token

# Notifications
SLACK_WEBHOOK_SECURITY=your-slack-webhook
```

## 🧪 Running Tests Locally

### Setup

```bash
# Install dependencies
pnpm install

# Start required services
pnpm db:up

# Run database migrations
pnpm db:migrate
```

### Individual Test Execution

Run each suite from `apps/api` with the root `.env.test` exported. The auth,
RBAC and MFA suites need the test database only; the security suite also needs
the API running (`pnpm --filter @apps/api dev:test`).

```bash
# Authentication
NODE_ENV=test node --conditions development --import tsx --test --test-force-exit tests/auth.integration.test.ts

# Authorization / RBAC
NODE_ENV=test node --conditions development --import tsx --test --test-force-exit tests/rbac.integration.test.ts

# General security suite
NODE_ENV=test node --conditions development --import tsx --test --test-force-exit tests/security.live.test.ts

# MFA
NODE_ENV=test node --conditions development --import tsx --test --test-force-exit tests/mfa.integration.test.ts

# Rate limiting (httpRateLimitPreHandler.test.ts and httpRateLimitRuleCoverage.test.ts,
# selected by their shared path prefix)
pnpm --filter @apps/api test tests/unit/security/httpRateLimit
```

### Debugging Tests

```bash
# Verbose output
NODE_ENV=test DEBUG=* node --conditions development --import tsx --test tests/auth.integration.test.ts

# Coverage report (unit suites; the script is test:unit:coverage, not test:coverage)
pnpm --filter @apps/api test:unit:coverage

# Specific node:test file
cd apps/api && NODE_ENV=test node --conditions development --import tsx --test tests/auth.integration.test.ts
```

> There is deliberately no debug recipe for `security/tests/*` here. Running one
> of those files directly reproduces the 404 bootstrap described in the status
> banner — it skips its way to a useless result rather than telling you
> anything. Start from [`security/tests/README.md`](../../security/tests/README.md).

## 📚 Security Best Practices

### Code Security

1. **Input Validation**: Always validate and sanitize user inputs
2. **Authentication**: Use strong authentication mechanisms
3. **Authorization**: Implement proper access controls
4. **Encryption**: Encrypt sensitive data at rest and in transit
5. **Error Handling**: Don't expose sensitive information in errors

### Infrastructure Security

1. **Container Security**: Use minimal base images, run as non-root
2. **Network Security**: Implement proper network segmentation
3. **Secrets Management**: Use secure secret storage
4. **Monitoring**: Implement comprehensive security monitoring
5. **Updates**: Keep dependencies and systems updated

### API Security

1. **Rate Limiting**: Implement rate limiting on all endpoints
2. **Input Validation**: Validate all inputs with strict schemas
3. **Authentication**: Require authentication for sensitive operations
4. **CORS**: Send no CORS header while no browser calls the API cross-origin; a feature that needs a cross-origin caller defines its own policy for its routes
5. **Headers**: Use security headers to prevent attacks

## 🔄 Continuous Improvement

### Regular Activities

- **Weekly**: Review security scan results
- **Monthly**: Update security policies and thresholds
- **Quarterly**: Conduct security assessment reviews
- **Annually**: Full security architecture review

### Metrics Tracking

- Vulnerability discovery and remediation time
- Security test coverage and effectiveness
- Compliance status and improvements
- Security incident frequency and impact

## 🆘 Incident Response

### Security Alert Handling

1. **Critical**: Immediate response required (15 minutes)
2. **High**: Urgent attention needed (1 hour)
3. **Medium**: Review required (4 hours)
4. **Low**: Track for next cycle (24 hours)

### Escalation Contacts

- Security Team: `#security-alerts`
- Development Team: `#development`
- Management: `#management`

## 📞 Support

For security-related questions or issues:

1. Check this documentation first
2. Review security scan reports
3. Contact the security team via `#security`
4. For critical issues, use emergency contacts

---

**Remember**: Security is everyone's responsibility. When in doubt, err on the side of caution and consult the security team.
