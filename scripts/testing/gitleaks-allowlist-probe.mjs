// @ts-check
/**
 * @file gitleaks-allowlist-probe.mjs
 * @description Proves that gitleaks, with the repository's configuration, reads the files that hold
 *   the product's code, its suites and its documents. It plants keys in a scratch tree: in source
 *   files, in a suite, in a report, in files whose names only resemble a generated one, and on a
 *   line whose comment asks gitleaks to pass over it, which no scan of this repository obeys. gitleaks
 *   then reads the tree and must report every planted key, at its line, and nothing else.
 *
 *   The keys are computed when it runs, so this file holds none. `.gitleaks.toml` holds no
 *   allowlist, which the suite of this module checks.
 *
 *   EXIT CODES: 0 every planted key was found and nothing else; 1 a key was missed or another
 *   line was reported; 3 the probe or gitleaks did not run.
 *
 *   Usage: `node scripts/testing/gitleaks-allowlist-probe.mjs`, with `gitleaks` on the PATH.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fieldsOf } from "./lib/issue-reminder.mjs";
import { isEntryPoint } from "./lib/script-entry.mjs";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * @description A key-shaped text: `length` characters of the alphabet, none repeated, so its entropy
 *   is above every rule's threshold on every run.
 * @param {number} length At most the 36 characters of the alphabet.
 * @returns {string}
 */
export function plantedKey(length) {
  return Array.from({ length }, (_, index) => ALPHABET[(index * 23 + 7) % ALPHABET.length]).join(
    ""
  );
}

/**
 * @typedef {object} Planted
 * @property {string} rule The rule that must report the line.
 * @property {string} text
 */
/**
 * @typedef {object} Case
 * @property {string} file Where the scratch tree holds it.
 * @property {readonly Planted[]} planted One line per rule that must report the file.
 */

const apiKey = Object.freeze({ rule: "generic-api-key", text: `api_key=${plantedKey(32)}` });

/** @type {readonly Case[]} */
export const CASES = Object.freeze([
  {
    file: "apps/api/src/infrastructure/adapters/GA4TrackingAdapter.ts",
    planted: [{ rule: "generic-api-key", text: `const apiSecret = "${plantedKey(32)}";` }],
  },
  {
    file: "packages/providers/linkedin/src/LinkedInAdapter.ts",
    planted: [
      { rule: "linkedin-client-id", text: `const linkedinClientId = "${plantedKey(14)}";` },
      { rule: "linkedin-client-secret", text: `const linkedinSecret = "${plantedKey(16)}";` },
    ],
  },
  {
    file: "apps/api/src/billing.ts",
    planted: [
      {
        rule: "stripe-access-token",
        text: `const stripe = "${["sk", "test", plantedKey(24)].join("_")}";`,
      },
    ],
  },
  { file: "apps/api/tests/unit/plant.test.ts", planted: [apiKey] },
  {
    file: "apps/api/src/marked.ts",
    planted: [{ ...apiKey, text: `${apiKey.text} // ${["gitleaks", "allow"].join(":")}` }],
  },
  { file: "docs/reports/scan.md", planted: [apiKey] },
  { file: "scripts/deploy-ico", planted: [apiKey] },
  { file: "docs/pnpm-lock.yaml.md", planted: [apiKey] },
  { file: "docs/infra/prisma/generated/notes.md", planted: [apiKey] },
]);

/** @typedef {{ file: string, line: number, rule: string }} Site */

/**
 * @description Compares what gitleaks reported with what was planted. A key counts as found only by
 *   its own rule: a configuration that silences that rule can leave a broader one to report the
 *   line. A second rule on a planted line is no problem.
 * @param {readonly Site[]} planted
 * @param {readonly Site[]} reported
 * @returns {string[]} One line per key its rule missed and per other line gitleaks reported.
 */
export function compareSites(planted, reported) {
  const lineOf = (/** @type {Site} */ { file, line }) => `${file}:${String(line)}`;
  const keyOf = (/** @type {Site} */ site) => `${lineOf(site)} (${site.rule})`;
  const found = new Set(reported.map(keyOf));
  const lines = new Set(planted.map(lineOf));
  return [
    ...planted
      .map(keyOf)
      .filter((key) => !found.has(key))
      .map((key) => `missed the key at ${key}`),
    ...reported.filter((site) => !lines.has(lineOf(site))).map((site) => `reported ${keyOf(site)}`),
  ];
}

if (isEntryPoint(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const config = path.join(root, ".gitleaks.toml");
  const scratch = mkdtempSync(path.join(tmpdir(), "gitleaks-probe-"));
  try {
    const tree = path.join(scratch, "tree");
    const report = path.join(scratch, "report.json");
    const sites = CASES.flatMap(({ file, planted }) => {
      const target = path.join(tree, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, `${planted.map(({ text }) => text).join("\n")}\n`);
      return planted.map(({ rule }, index) => ({ file, line: index + 1, rule }));
    });
    const { status } = spawnSync(
      "gitleaks",
      [
        "dir",
        ".",
        "--config",
        config,
        "--ignore-gitleaks-allow",
        "--no-banner",
        "--redact",
        "--report-path",
        report,
      ],
      { cwd: tree, stdio: ["ignore", "ignore", "inherit"] }
    );
    /** @type {unknown} */
    const findings = JSON.parse(readFileSync(report, "utf8"));
    if (!Array.isArray(findings)) throw new Error("the report is not a list");
    const problems = compareSites(
      sites,
      findings.map((entry) => {
        const { File: file, StartLine: line, RuleID: rule } = fieldsOf(entry);
        return { file: String(file), line: Number(line), rule: String(rule) };
      })
    );
    for (const problem of problems) {
      process.stdout.write(`::error title=.gitleaks.toml hides or reports too much::${problem}\n`);
    }
    if (problems.length === 0) {
      process.stdout.write(
        `gitleaks-allowlist-probe: ${String(sites.length)} planted keys found (gitleaks exit ${String(status)}).\n`
      );
    }
    process.exitCode = problems.length === 0 ? 0 : 1;
  } catch (error) {
    process.stdout.write(
      `::error title=The gitleaks probe did not run::${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 3;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
