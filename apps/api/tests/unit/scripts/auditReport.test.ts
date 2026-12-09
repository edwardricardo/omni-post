/**
 * @file auditReport.test.ts
 * @description Pins `classifyAudit` of `scripts/testing/lib/audit-report.mjs`, the one place the
 *   verdict of `pnpm audit --audit-level moderate --json` is decided: FOUND naming each advisory
 *   when the report's `advisories` map holds one, CLEAN when the report parses, its map is empty and
 *   pnpm exited 0, UNMEASURED for anything else. `metadata.vulnerabilities` counts the ignored and
 *   the below-level advisories too, so no verdict is read from it. The FOUND case reads a report
 *   that `pnpm audit --audit-level moderate --json` (pnpm 12.6.0) wrote for a scratch project whose
 *   lockfile holds `minimist@1.2.5`, recorded as the fixture.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

type AuditVerdict =
  | { readonly verdict: "FOUND"; readonly advisories: readonly string[] }
  | { readonly verdict: "CLEAN" }
  | { readonly verdict: "UNMEASURED"; readonly reason: string };

interface AuditReportModule {
  readonly classifyAudit: (stdout: string, exitCode: number | null) => AuditVerdict;
}

const { classifyAudit } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/audit-report.mjs")
)) as AuditReportModule;

/** What `pnpm audit --audit-level moderate --json` printed for a lockfile holding `minimist@1.2.5`. */
const RECORDED = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "fixtures/audit-report-with-an-advisory.json"
  ),
  "utf8"
);

interface Vulnerabilities {
  readonly info: number;
  readonly low: number;
  readonly moderate: number;
  readonly high: number;
  readonly critical: number;
}

interface Metadata {
  readonly vulnerabilities: Vulnerabilities;
  readonly dependencies: number;
  readonly devDependencies: number;
  readonly optionalDependencies: number;
  readonly totalDependencies: number;
}

interface AuditReport {
  readonly advisories: Readonly<Record<string, unknown>>;
  readonly metadata: Metadata;
}

const makeVulnerabilities = (overrides: Partial<Vulnerabilities> = {}): Vulnerabilities => ({
  info: 0,
  low: 0,
  moderate: 0,
  high: 0,
  critical: 0,
  ...overrides,
});

/** The clean report, in the shape the same pnpm wrote for a lockfile holding `minimist@1.2.8`. */
const makeReport = (overrides: Partial<AuditReport> = {}): AuditReport => ({
  advisories: {},
  metadata: {
    vulnerabilities: makeVulnerabilities(),
    dependencies: 1,
    devDependencies: 0,
    optionalDependencies: 0,
    totalDependencies: 1,
  },
  ...overrides,
});

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const recorded: unknown = JSON.parse(RECORDED);
/** The recorded report's `advisories` map, which holds one advisory. */
const RECORDED_ADVISORIES =
  isRecord(recorded) && isRecord(recorded.advisories) ? recorded.advisories : {};

let report: AuditReport = makeReport();

beforeEach(() => {
  report = makeReport();
});

describe("classifyAudit", () => {
  it("returns FOUND naming the advisory given a recorded report that holds one", () => {
    const verdict = classifyAudit(RECORDED, 1);

    expect(verdict).toStrictEqual({
      verdict: "FOUND",
      advisories: ["minimist GHSA-xvch-5gv4-984h (critical)"],
    });
  });

  it("returns CLEAN given an empty advisories map", () => {
    const verdict = classifyAudit(JSON.stringify(report), 0);

    expect(verdict).toStrictEqual({ verdict: "CLEAN" });
  });

  it("returns UNMEASURED when stdout is not JSON", () => {
    const verdict = classifyAudit("", 1);

    expect(verdict).toStrictEqual({ verdict: "UNMEASURED", reason: "stdout is not JSON" });
  });

  it("returns UNMEASURED given JSON that is no audit report", () => {
    const answer = JSON.stringify({ error: { code: "ERR_PNPM_AUDIT_BAD_RESPONSE" } });

    const verdict = classifyAudit(answer, 1);

    expect(verdict).toStrictEqual({
      verdict: "UNMEASURED",
      reason: "stdout is JSON but holds no advisories map, so it is no audit report",
    });
  });

  it.each<[string, () => string, string]>([
    [
      "no object",
      () => JSON.stringify([report]),
      "stdout is JSON but no object, so it is no audit report",
    ],
    [
      "no advisories map",
      () => JSON.stringify({ metadata: report.metadata }),
      "stdout is JSON but holds no advisories map, so it is no audit report",
    ],
    [
      "no metadata",
      () => JSON.stringify({ advisories: {} }),
      "stdout is JSON but holds no metadata, so it is no audit report",
    ],
    [
      "no vulnerabilities in its metadata",
      () => JSON.stringify({ advisories: {}, metadata: { dependencies: 1 } }),
      "stdout is JSON but its metadata holds no vulnerabilities, so it is no audit report",
    ],
  ])("returns UNMEASURED naming what the report lacks: %s", (_label, answer, reason) => {
    const verdict = classifyAudit(answer(), 0);

    expect(verdict).toStrictEqual({ verdict: "UNMEASURED", reason });
  });

  it("does not read metadata.vulnerabilities to decide", () => {
    const countsAdvisoriesItHolds = makeReport({
      metadata: { ...report.metadata, vulnerabilities: makeVulnerabilities({ high: 3 }) },
    });
    const countsNone = makeReport({ advisories: RECORDED_ADVISORIES });

    const clean = classifyAudit(JSON.stringify(countsAdvisoriesItHolds), 0);
    const found = classifyAudit(JSON.stringify(countsNone), 1);

    expect(clean).toStrictEqual({ verdict: "CLEAN" });
    expect(found).toStrictEqual({
      verdict: "FOUND",
      advisories: ["minimist GHSA-xvch-5gv4-984h (critical)"],
    });
  });

  it("returns UNMEASURED when pnpm exits non-zero with a report that names no advisory", () => {
    const verdict = classifyAudit(JSON.stringify(report), 1);

    expect(verdict).toStrictEqual({
      verdict: "UNMEASURED",
      reason: "pnpm exited 1 with a report that names no advisory",
    });
  });

  it("returns UNMEASURED given an advisories array or a report without metadata.vulnerabilities", () => {
    const asArray = JSON.stringify({ ...report, advisories: [] });
    const withoutCounts = JSON.stringify({ advisories: RECORDED_ADVISORIES, metadata: {} });

    const fromArray = classifyAudit(asArray, 0);
    const fromNoCounts = classifyAudit(withoutCounts, 1);

    expect(fromArray).toStrictEqual({
      verdict: "UNMEASURED",
      reason: "stdout is JSON but holds no advisories map, so it is no audit report",
    });
    expect(fromNoCounts).toStrictEqual({
      verdict: "UNMEASURED",
      reason: "stdout is JSON but its metadata holds no vulnerabilities, so it is no audit report",
    });
  });

  it("returns UNMEASURED when a signal ended pnpm with a report that names no advisory", () => {
    const verdict = classifyAudit(JSON.stringify(report), null);

    expect(verdict).toStrictEqual({
      verdict: "UNMEASURED",
      reason: "pnpm was ended by a signal with a report that names no advisory",
    });
  });
});
