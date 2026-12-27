// @ts-check
/**
 * @file run-roots.mjs
 * @description The code files the repository itself runs outside the deployables: a seed, a job of
 *   the CI, the configuration a tool loads.
 *
 *   A runner is a file a machine executes: a workflow, a shell script, a git hook, `turbo.json`, a
 *   Dockerfile, a compose file. A script of a package manifest is run when a runner names it after
 *   a package-manager or turbo word, when `turbo.json` names it, when it is a lifecycle script or
 *   the hook of a run script, or when a run script names it, repeated until nothing is added. A
 *   person who types a command is not a runner, so a script only a document names is not run.
 *
 *   A code file is run when a runner or a run script starts it with a runtime (`tsx <file>`). A
 *   path a command only names, as the target of a search or an argument of the program, is not. The
 *   configuration Prisma loads by convention is run by every command that runs Prisma, and the
 *   commands its strings hold are read like a runner's.
 *
 *   The reading is of text, line by line: a command split over lines, or built from a variable, is
 *   not read, and the file it starts is then reported as code nothing runs. An environment file is
 *   never opened.
 * @layer infrastructure
 */
import path from "node:path";
import { listTrackedFiles, readText } from "../lib/record-helpers.mjs";

/** @typedef {{ name: string, scripts: Record<string, string>, staged: unknown }} Manifest */

const { posix } = path;
const ENVIRONMENT_FILE = /(^|\/)\.env[^/]*$/;
const CODE_PATH = /^[\w@./-]+\.(?:ts|mts|cts|tsx|js|mjs|cjs)$/;
const RUNNER =
  /^\.github\/workflows\/.+\.ya?ml$|\.sh$|^\.husky\/[^/._][^/]*$|(^|\/)turbo\.json$|(^|\/)Dockerfile[^/]*$|(^|\/)docker-compose[^/]*\.ya?ml$|(^|\/)compose[^/]*\.ya?ml$/;
const COMMAND = /\b(pnpm|npm|yarn|npx|turbo|tsx|node|ts-node|bash|sh|prisma)\b([^\n|;&)]*)/g;
const TURBO_NAME = /"(?:\^|\/\/#|[\w@/.-]+#)?([\w:.-]+)"/g;
const COMMENT_LINE = /^\s*(#|\/\/)/;
const LIFECYCLE = new Set([
  "prepare",
  "preinstall",
  "postinstall",
  "prepack",
  "postpack",
  "prepublishOnly",
]);
const PACKAGE_MANAGERS = new Set(["pnpm", "npm", "yarn", "turbo"]);
const RUNTIMES = new Set(["tsx", "node", "ts-node", "vite-node", "bun"]);
const FILTER_FLAGS = new Set(["--filter", "-F", "-C", "--dir"]);
const PRISMA_CONFIGURATION = "prisma.config.ts";

/** @param {string} word */
const unquoted = (word) => word.replace(/^["'`,]+|["'`,]+$/g, "");

/**
 * @description The packages a command's filter flags name; none when it carries no filter.
 * @param {readonly string[]} words
 * @returns {string[]}
 */
function filtersOf(words) {
  const after = words.slice(1).filter((_, index) => FILTER_FLAGS.has(words[index] ?? ""));
  const joined = words
    .filter((word) => word.startsWith("--filter="))
    .map((word) => word.slice("--filter=".length));
  return [...after, ...joined];
}

/**
 * @description The word a runtime starts: the first that follows it, its flags and the value of a
 *   flag aside.
 * @param {readonly string[]} words The words after the runtime's.
 * @returns {string | undefined} A code path, or nothing when the first word is another thing.
 */
function startedBy(words) {
  let afterFlag = false;
  for (const word of words) {
    if (word.startsWith("-")) {
      afterFlag = !word.includes("=");
    } else if (CODE_PATH.test(word)) {
      return word;
    } else if (afterFlag) {
      afterFlag = false;
    } else {
      return undefined;
    }
  }
  return undefined;
}

/** What the runners of one repository start, found by following each script they run. */
class RunRoots {
  /** @param {string} root */
  constructor(root) {
    this.root = root;
    /** @type {string[]} */
    this.errors = [];
    const tracked = listTrackedFiles(root);
    if ("error" in tracked) this.errors.push(tracked.error);
    this.files = ("error" in tracked ? [] : tracked.value).filter(
      (file) => !ENVIRONMENT_FILE.test(file) && !file.includes("node_modules/")
    );
    this.known = new Set(this.files);
    /** @type {Map<string, Manifest>} */
    this.manifests = new Map();
    /** @type {Map<string, string[]>} Script name to the directories whose manifest holds it. */
    this.holders = new Map();
    /** @type {Set<string>} */
    this.started = new Set();
    /** @type {Set<string>} */
    this.run = new Set();
    /** @type {{ directory: string, script: string }[]} */
    this.pending = [];
  }

  /**
   * @param {string} file
   * @returns {string}
   */
  read(file) {
    const text = readText(this.root, file);
    if (!("error" in text)) return text.value;
    this.errors.push(text.error);
    return "";
  }

  readManifests() {
    for (const file of this.files.filter((name) => posix.basename(name) === "package.json")) {
      const directory = posix.dirname(file) === "." ? "" : posix.dirname(file);
      try {
        const { name = file, scripts = {}, "lint-staged": staged } = JSON.parse(this.read(file));
        this.manifests.set(directory, { name, scripts, staged });
        for (const script of Object.keys(scripts)) {
          this.holders.set(script, [...(this.holders.get(script) ?? []), directory]);
        }
      } catch {
        this.errors.push(`${file} is not JSON`);
      }
    }
  }

  /**
   * @param {string} directory
   * @param {string} script
   */
  runScript(directory, script) {
    const key = `${directory}#${script}`;
    if (this.run.has(key)) return;
    this.run.add(key);
    this.pending.push({ directory, script });
  }

  /**
   * @description The tracked file a path names: from the place that names it, from the root, or by
   *   its end when one file alone ends that way.
   * @param {string} word
   * @param {string} base
   * @returns {string | undefined}
   */
  fileNamed(word, base) {
    const fromBase = posix.isAbsolute(word) ? word : posix.join(base, word);
    const direct = [fromBase, posix.normalize(word)].find((file) => this.known.has(file));
    if (direct !== undefined || !word.includes("/")) return direct;
    const end = `/${word.replace(/^[./]+/, "")}`;
    const ending = this.files.filter((file) => file.endsWith(end));
    return ending.length === 1 ? ending[0] : undefined;
  }

  /**
   * @param {string} text
   * @param {string} base The directory a relative path of the text starts from.
   * @param {string} [manifest] The manifest's directory when the text is one of its scripts, whose
   *   own scripts win over a namesake elsewhere.
   */
  scan(text, base, manifest) {
    for (const line of text.split("\n")) {
      if (COMMENT_LINE.test(line)) continue;
      for (const [, program = "", rest = ""] of line.matchAll(COMMAND)) {
        const words = rest
          .split(/\s+/)
          .filter((word) => word.length > 0)
          .map(unquoted);
        if (PACKAGE_MANAGERS.has(program)) this.runNamedScripts(program, words, manifest);
        if (program === "prisma" || words.includes("prisma")) this.runPrisma(base);
        this.runStartedFiles([program, ...words], base);
      }
    }
  }

  /**
   * @param {string} program
   * @param {readonly string[]} words
   * @param {string | undefined} manifest
   */
  runNamedScripts(program, words, manifest) {
    const filters = filtersOf(words);
    for (const word of words) {
      const holders = this.holders.get(word) ?? [];
      for (const directory of holders) {
        const own = manifest !== undefined && holders.includes(manifest) && program !== "turbo";
        const chosen =
          filters.length > 0
            ? filters.some((filter) => this.filterNames(filter, directory))
            : !own || directory === manifest;
        if (chosen) this.runScript(directory, word);
      }
    }
  }

  /**
   * @param {string} filter
   * @param {string} directory
   * @returns {boolean}
   */
  filterNames(filter, directory) {
    if (filter.endsWith("...") || filter.includes("*")) return true;
    const names = [this.manifests.get(directory)?.name, directory, posix.basename(directory)];
    return names.includes(filter.replace(/^[.{}/]+|[.{}/]+$/g, ""));
  }

  /** @param {string} base */
  runPrisma(base) {
    const file = this.fileNamed(PRISMA_CONFIGURATION, base);
    if (file === undefined || this.started.has(file)) return;
    this.started.add(file);
    this.scan(this.read(file), posix.dirname(file), posix.dirname(file));
  }

  /**
   * @param {readonly string[]} words
   * @param {string} base
   */
  runStartedFiles(words, base) {
    words.forEach((word, index) => {
      if (!RUNTIMES.has(word)) return;
      const started = startedBy(words.slice(index + 1));
      const file = started === undefined ? undefined : this.fileNamed(started, base);
      if (file !== undefined) this.started.add(file);
    });
  }

  readRunners() {
    for (const file of this.files.filter((name) => RUNNER.test(name))) {
      const text = this.read(file);
      if (posix.basename(file) !== "turbo.json") {
        this.scan(text, "");
        continue;
      }
      for (const [, name = ""] of text.matchAll(TURBO_NAME)) {
        for (const directory of this.holders.get(name) ?? []) this.runScript(directory, name);
      }
    }
    for (const [directory, { scripts, staged }] of this.manifests) {
      for (const script of Object.keys(scripts)) {
        if (LIFECYCLE.has(script)) this.runScript(directory, script);
      }
      // one command per line, as the reading expects
      if (staged !== undefined) this.scan(JSON.stringify(staged, null, 1), directory);
    }
  }

  followScripts() {
    for (let next = this.pending.pop(); next !== undefined; next = this.pending.pop()) {
      const { directory, script } = next;
      const scripts = this.manifests.get(directory)?.scripts ?? {};
      for (const hook of [`pre${script}`, `post${script}`]) {
        if (hook in scripts) this.runScript(directory, hook);
      }
      this.scan(scripts[script] ?? "", directory, directory);
    }
  }
}

/**
 * @description Reads what the repository runs outside its deployables.
 * @param {string} root The repository's root.
 * @returns {{ files: string[], errors: string[] }} The code files it starts, sorted, and each file
 *   that could not be read.
 */
export function readRunRoots(root) {
  const roots = new RunRoots(root);
  roots.readManifests();
  if (roots.errors.length === 0) {
    roots.readRunners();
    roots.followScripts();
  }
  return { files: [...roots.started].sort(), errors: roots.errors };
}
