// @ts-check
/**
 * @file gate.mjs
 * @description Fitness check #60: nothing new stays in the repository that nothing uses.
 *
 *   It reads the repository's source, builds one symbol graph of it, marks what the deployables
 *   reach, reads who calls each route and what the code declares by name, and compares what nothing
 *   uses with two lists: the baseline, which only shrinks, and the declarations, each with a proof
 *   read on every run (`lists.mjs`). The groups are in `findings.mjs`. Nothing is built, nothing
 *   boots, and no environment file is opened.
 *
 *   A finding is settled in one of three ways: the thing is used, the thing leaves, or, when it is
 *   in use where no detector looks or an open record of the plan will use it, it is declared.
 *
 *   Usage: `node scripts/testing/unused-code/gate.mjs [--root <dir>] [--update | --json]`.
 *   `--update` drops from the baseline the entries that no longer stand, follows the ones whose file
 *   git records as renamed since the base, or since the last commit with no base, and adds none; `--json` prints the findings and judges nothing. The root defaults to the
 *   repository this file is in. With a base in the variable `FITNESS_BASE_REF`, an entry the base's
 *   baseline did not hold fails too.
 *
 *   Exit 0 clean; 1 a finding neither list holds, a baseline entry with no finding, whose file moved
 *   or that the base did not hold, or a declaration that no longer stands; 2 a usage error; 3, which wins over 1, what could not be measured: an
 *   entry point or a catalogue that is missing, an import of production code that resolves to
 *   nothing, routes on which the source and the committed route table disagree, a list or a plan
 *   that cannot be read, no file or no route at all.
 * @layer infrastructure
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePlan, readSources, findRecords } from "../../plan/plan-records.mjs";
import {
  EXIT,
  cliResult,
  isEntryPoint,
  listTrackedFiles,
  messageOf,
  readText,
  renderJson,
} from "../lib/record-helpers.mjs";
import { baselineAt, renamesSince } from "./base-list.mjs";
import { readDeclaredNames } from "./declared-names.mjs";
import { GROUPS, findUnused } from "./findings.mjs";
import {
  LISTS,
  grownSince,
  judge,
  parseBaseline,
  parseDeclared,
  updatedBaseline,
} from "./lists.mjs";
import { buildProgram } from "./program.mjs";
import { classifyRoutes } from "./routes.mjs";
import { readRunRoots } from "./run-roots.mjs";
import { PRODUCTION, sweepGraph } from "./sweep.mjs";
import { buildSymbolGraph } from "./symbol-graph.mjs";

/** @typedef {import("./findings.mjs").Finding} Finding */
/** @typedef {import("./lists.mjs").Sources} Sources */
/** @typedef {{ code: number, output: string }} CliResult */

const DEFAULT_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ROUTE_TABLE = "apps/api/route-table.json";
const USAGE = "usage: node scripts/testing/unused-code/gate.mjs [--root <dir>] [--update | --json]";
const PREFIX = "unused-code-gate: ";

/**
 * @param {string} root
 * @param {string} file
 * @param {string[]} errors
 * @returns {unknown}
 */
function readJson(root, file, errors) {
  const text = readText(root, file);
  if ("error" in text) {
    errors.push(text.error);
    return undefined;
  }
  return parsed(text.value, file, errors);
}

/**
 * @param {string} text
 * @param {string} name What the text is, for the message.
 * @param {string[]} errors
 * @returns {unknown}
 */
function parsed(text, name, errors) {
  try {
    return JSON.parse(text);
  } catch {
    errors.push(`${name} is not JSON`);
    return undefined;
  }
}

/**
 * @description Runs every detector over a repository.
 * @param {string} root The repository's root.
 * @returns {{ findings: Finding[], errors: string[], measured: string }} The findings, what could
 *   not be measured, and the size of what was.
 */
export function measure(root) {
  /** @type {string[]} */
  const errors = [];
  const routeTable = readJson(root, ROUTE_TABLE, errors);
  const operation = readRunRoots(root);
  errors.push(...operation.errors);
  if (!Array.isArray(routeTable) || routeTable.length === 0) {
    errors.push(`${ROUTE_TABLE} holds no list of routes`);
    return { findings: [], errors, measured: "nothing" };
  }
  const program = buildProgram(root);
  const graph = buildSymbolGraph(program);
  const sweep = sweepGraph(graph, operation.files);
  const names = readDeclaredNames(program);
  const read = classifyRoutes({ program, nodes: graph.nodes, deadLabels: sweep.dead, routeTable });
  const unresolved = graph.unresolvedImports.filter(
    ({ cat, specifier }) => PRODUCTION.has(cat) && !isBuiltin(specifier)
  );
  errors.push(
    ...program.errors,
    ...graph.errors,
    ...sweep.errors,
    ...names.errors,
    ...read.errors,
    ...read.tableMismatch.map(({ method, path: route, site }) =>
      site === ""
        ? `${ROUTE_TABLE} holds ${route}, which the source does not register`
        : `${site} registers ${method} ${route}, which ${ROUTE_TABLE} does not hold`
    ),
    ...unresolved.map(
      ({ specifier }) => `production code imports ${specifier}, which resolves to no file`
    )
  );
  return {
    findings: findUnused({ nodes: graph.nodes, sweep, routes: read.routes, names }),
    errors: [...new Set(errors)],
    measured: `${String(graph.nodes.length)} declarations, ${String(read.routes.length)} routes`,
  };
}

/**
 * @description The text of a file of the repository. A tracked link can name any file of the
 *   machine, so a path that is or crosses a link is not read.
 * @param {string} root
 * @param {string} file
 * @returns {string | null}
 */
function textInside(root, file) {
  try {
    const place = path.join(realpathSync(root), file);
    return realpathSync(place) === place ? readFileSync(place, "utf8") : null;
  } catch {
    // a file that is not there shows no use
    return null;
  }
}

/**
 * @param {string} root
 * @param {string[]} errors
 * @returns {Sources}
 */
function sourcesOf(root, errors) {
  const tracked = listTrackedFiles(root);
  if ("error" in tracked) errors.push(tracked.error);
  const { sources, failures } = readSources(root);
  const plan = parsePlan(sources);
  errors.push(...failures, ...plan.failures);
  return {
    tracked: new Set("error" in tracked ? [] : tracked.value),
    read: (file) => textInside(root, file),
    planStates: (id) =>
      findRecords(plan.records, id).map(({ state }) => state ?? "without a state"),
  };
}

/**
 * @param {readonly Finding[]} findings
 * @returns {string}
 */
const countsOf = (findings) =>
  GROUPS.map(
    (group) => `${group} ${String(findings.filter((finding) => finding.group === group).length)}`
  ).join(", ");

/** @param {Finding} finding */
const shown = ({ group, file, line, key, state }) =>
  `[${group}] ${file}:${String(line)} ${key}: ${state}`;

/**
 * @description The entries a change wrote into the baseline by hand. A base with no baseline is the
 *   one the list lands on, and any entry stands.
 * @param {string} root
 * @param {string | undefined} base What names the commit the change starts from.
 * @param {readonly import("./lists.mjs").Entry[]} head
 * @param {ReadonlyMap<string, string>} renames
 * @param {string[]} errors
 * @returns {import("./lists.mjs").Entry[]}
 */
function writtenByHand(root, base, head, renames, errors) {
  if (base === undefined || base === "") return [];
  const text = baselineAt(root, base);
  if ("error" in text) {
    errors.push(text.error);
    return [];
  }
  if (text.value === null) return [];
  const { entries, errors: unread } = parseBaseline(
    parsed(text.value, `${LISTS.baseline} of ${base}`, errors)
  );
  errors.push(...unread);
  return grownSince(entries, head, renames);
}

/**
 * @typedef {object} Run
 * @property {typeof measure} measureTree What reads the repository.
 * @property {string | undefined} base What names the commit the change starts from.
 */

/**
 * @description Compares the repository with its lists.
 * @param {string} root The repository's root.
 * @param {boolean} update Whether to write in the baseline what left and what moved.
 * @param {Run} run
 * @returns {Promise<CliResult>}
 */
async function check(root, update, { measureTree, base }) {
  const { findings, errors, measured } = measureTree(root);
  const baseline = parseBaseline(readJson(root, LISTS.baseline, errors));
  const declared = parseDeclared(readJson(root, LISTS.declared, errors));
  const sources = sourcesOf(root, errors);
  errors.push(...baseline.errors, ...declared.errors);
  const renamed = renamesSince(root, base || "HEAD");
  if ("error" in renamed) errors.push(renamed.error);
  const renames = "error" in renamed ? new Map() : renamed.value;
  const byHand = writtenByHand(root, base, baseline.entries, renames, errors);
  if (errors.length > 0) {
    return cliResult(EXIT.UNREAD, [
      ...errors.map((error) => `${PREFIX}not measured: ${error}`),
      `${PREFIX}${String(errors.length)} problems; the lists were not judged`,
    ]);
  }
  const lists = { baseline: baseline.entries, declared: declared.entries };
  const verdict = judge(findings, lists, sources, renames);
  const stale = verdict.settled.length + verdict.moved.length;
  if (update && stale > 0) {
    const document = updatedBaseline(baseline.entries, verdict);
    const file = path.join(root, LISTS.baseline);
    writeFileSync(file, await renderJson(file, document));
  }
  const settled = update ? [] : verdict.settled;
  const moved = update ? [] : verdict.moved;
  const lines = [
    ...verdict.added.map((finding) => `${PREFIX}nothing uses ${shown(finding)}`),
    ...settled.map(
      ({ group, file, key }) => `${PREFIX}settled, drop it with --update: [${group}] ${file} ${key}`
    ),
    ...moved.map(
      ({ from, to }) =>
        `${PREFIX}moved, follow it with --update: [${from.group}] ${from.file} ${from.key} is in ${to.file}`
    ),
    ...byHand.map(
      ({ group, file, key }) =>
        `${PREFIX}the baseline took an entry its base did not hold: [${group}] ${file} ${key}`
    ),
    ...verdict.declarations.map((problem) => `${PREFIX}declaration ${problem}`),
  ];
  const held = lists.baseline.length - (update ? verdict.settled.length : 0);
  const summary =
    `${PREFIX}${measured}; ${countsOf(findings)}; ${String(held)} in the baseline, ` +
    `${String(lists.declared.length)} declared; ${String(lines.length)} violations`;
  const help =
    verdict.added.length === 0
      ? []
      : [
          `${PREFIX}use it, delete it, or declare it in ${LISTS.declared} with the text that shows ` +
            "its use or the open plan record that will use it; the baseline takes no new entry",
        ];
  return cliResult(lines.length === 0 ? EXIT.CLEAN : EXIT.VERDICT, [...lines, ...help, summary]);
}

/**
 * @description Runs the command.
 * @param {readonly string[]} argv The arguments after the script's name.
 * @param {Partial<Run>} [run] What it runs with; the variable `FITNESS_BASE_REF` names the base.
 * @returns {Promise<CliResult>} The exit code and what to print; what throws is not measured.
 */
export async function runCli(argv, run = {}) {
  const { measureTree = measure, base = process.env["FITNESS_BASE_REF"] } = run;
  try {
    return await runCommand(argv, { measureTree, base });
  } catch (error) {
    return cliResult(EXIT.UNREAD, [`${PREFIX}not measured: ${messageOf(error)}`]);
  }
}

/**
 * @param {readonly string[]} argv
 * @param {Run} run
 * @returns {Promise<CliResult>}
 */
async function runCommand(argv, run) {
  const rest = [...argv];
  let root = DEFAULT_ROOT;
  if (rest[0] === "--root") {
    const given = rest[1];
    if (given === undefined || given === "") return cliResult(EXIT.USAGE, [USAGE]);
    root = path.resolve(given);
    rest.splice(0, 2);
  }
  const [mode, ...others] = rest;
  if (others.length > 0 || ![undefined, "--update", "--json"].includes(mode)) {
    return cliResult(EXIT.USAGE, [USAGE]);
  }
  if (mode !== "--json") return check(root, mode === "--update", run);
  const { findings, errors } = run.measureTree(root);
  const output = JSON.stringify({ findings, errors }, null, 2);
  return cliResult(errors.length > 0 ? EXIT.UNREAD : EXIT.CLEAN, [output]);
}

if (isEntryPoint(import.meta.url)) {
  const { code, output } = await runCli(process.argv.slice(2));
  (code === EXIT.CLEAN ? process.stdout : process.stderr).write(output);
  process.exitCode = code;
}
