// @ts-check
/**
 * @file audit-report.mjs
 * @description The verdict of one `pnpm audit --audit-level moderate --json` run, decided here and
 *   nowhere else. pnpm prints the report on stdout, and only a document that parses as the report,
 *   an object with an `advisories` map and a `metadata.vulnerabilities` object, is a measurement:
 *   - FOUND, naming each advisory, when the `advisories` map holds one, whatever pnpm exited with;
 *   - CLEAN when the map is empty and pnpm exited 0;
 *   - UNMEASURED for anything else: no JSON on stdout (a request error such as
 *     `ERR_PNPM_AUDIT_BAD_RESPONSE` goes to stderr), JSON that is not the report, or a report that
 *     names no advisory from a run that did not exit 0.
 *   The map holds the advisories at or above `--audit-level` that `auditConfig.ignoreGhsas` does not
 *   ignore. `metadata.vulnerabilities` counts every advisory, the ignored and the below-level ones
 *   too, so its counts never decide a verdict: only its presence marks the document as the report.
 *   This is the rule of the security audit step of `.github/workflows/ci.yml`. The module imports
 *   nothing, so a command that loads no package can use it.
 * @layer infrastructure
 */

/**
 * @typedef {{ verdict: "FOUND", advisories: string[] } | { verdict: "CLEAN" } |
 *   { verdict: "UNMEASURED", reason: string }} AuditVerdict
 */

/** @type {(value: unknown) => value is Record<string, unknown>} */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** @type {(value: unknown, otherwise: string) => string} */
const textOr = (value, otherwise) =>
  typeof value === "string" && value.trim() !== "" ? value : otherwise;

/**
 * @param {string} key The advisory's key in the report's map.
 * @param {unknown} value The advisory.
 * @returns {string} `<module> <GHSA id> (<severity>)`, each part the report's own text, or words
 *   that say it is missing.
 */
function advisoryName(key, value) {
  const advisory = isObject(value) ? value : {};
  return `${textOr(advisory.module_name, "an unnamed module")} ${textOr(advisory.github_advisory_id, `advisory ${key}`)} (${textOr(advisory.severity, "no severity")})`;
}

/**
 * @description Decides the verdict of one audit run from its report alone.
 * @param {string} stdout What `pnpm audit --audit-level moderate --json` printed on stdout.
 * @param {number | null} exitCode Its exit code; `null` when a signal ended it.
 * @returns {AuditVerdict} FOUND with each advisory's name, CLEAN, or UNMEASURED with the reason.
 */
export function classifyAudit(stdout, exitCode) {
  /** @type {unknown} */
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    return { verdict: "UNMEASURED", reason: "stdout is not JSON" };
  }
  if (
    !isObject(report) ||
    !isObject(report.advisories) ||
    !isObject(report.metadata) ||
    !isObject(report.metadata.vulnerabilities)
  ) {
    return {
      verdict: "UNMEASURED",
      reason:
        "stdout is JSON but not an audit report: no advisories map and metadata.vulnerabilities",
    };
  }
  const advisories = Object.entries(report.advisories).map(([key, value]) =>
    advisoryName(key, value)
  );
  if (advisories.length > 0) return { verdict: "FOUND", advisories };
  if (exitCode !== 0) {
    return {
      verdict: "UNMEASURED",
      reason: `pnpm ${exitCode === null ? "was ended by a signal" : `exited ${String(exitCode)}`} with a report that names no advisory`,
    };
  }
  return { verdict: "CLEAN" };
}
