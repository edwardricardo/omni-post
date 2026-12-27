// @ts-check
/**
 * @file file-categories.mjs
 * @description Which TypeScript files of the tree the unused-code gate reads, and what each one is:
 *   code a deployable runs (`prod`, `infra`, `next`), a declaration file, a test or tooling. The
 *   reach of a declaration is decided by these categories, so they are read from the path alone and
 *   never from the content.
 *
 *   Dot-directories and dot-files are never listed: they hold environment files and the build output
 *   of a framework.
 * @layer infrastructure
 */
import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * @typedef {"prod" | "infra" | "next" | "test" | "tooling" | "decl" | "generated" | "external"} FileCategory
 */

/** The top-level folders that hold the repository's own TypeScript. */
const SOURCE_FOLDERS = ["apps", "packages", "infra", "scripts", "performance", "security"];

const SKIPPED_FOLDERS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  "out",
  "storybook-static",
]);

const PRISMA_FOLDER = "infra/prisma";
const GENERATED_FOLDER = "generated";
const GENERATED_PREFIX = `${PRISMA_FOLDER}/${GENERATED_FOLDER}/`;

const TEST_SUFFIX = /\.(test|spec|test-d|bench)\.tsx?$/;
const STORY_SUFFIX = /\.stories\.tsx?$/;
const TEST_FOLDER =
  /(^|\/)(__tests__|__mocks__|tests?|e2e|test-utils|testing|fixtures|storybook|stories)\//;
const TEST_FILE_NAME = /^(test-|vitest[-.]|playwright[-.])/;
const TEST_PACKAGES = ["packages/test-contracts/", "packages/vitest-shared/"];

/** @type {ReadonlySet<string>} */
const DEPLOYED = new Set(["prod", "infra", "next"]);

/**
 * @description Whether a category names code that a deployable runs.
 * @param {string | undefined} category - A file's category.
 * @returns {boolean} True for `prod`, `infra` and `next`.
 */
export const isDeployed = (category) => category !== undefined && DEPLOYED.has(category);

/**
 * @description Whether a folder is build output or installed code, which holds no source of the tree.
 * @param {string} name - The folder's own name.
 * @returns {boolean} True when the folder is not entered.
 */
export const isSkippedFolder = (name) => name.startsWith(".") || SKIPPED_FOLDERS.has(name);

/**
 * @description Whether a path is outside the repository's own files: above the tree or installed.
 * @param {string} file - The path from the tree's root.
 * @returns {boolean} True when the tree does not own the file.
 */
export const isForeign = (file) => file.startsWith("..") || file.includes("node_modules/");

/**
 * @description The category a file has by its place alone, as if its name said nothing of tests.
 * @param {string} file - The path from the tree's root.
 * @returns {FileCategory} `next`, `prod`, `infra` or `tooling`.
 */
export function categoryOfPlace(file) {
  if (file.startsWith("apps/admin/") || file.startsWith("apps/client/")) return "next";
  if (/^apps\/(api|workers)\/src\//.test(file) || /^packages\/.+\/src\//.test(file)) return "prod";
  if (/^infra\/[^/]+\/src\//.test(file)) return "infra";
  return "tooling";
}

/**
 * @description Whether a file's name or one of its folders says it is test code.
 * @param {string} file - The path from the tree's root.
 * @returns {boolean} True for tests, stories, fixtures and test packages.
 */
const isTestNamed = (file) =>
  TEST_SUFFIX.test(file) ||
  STORY_SUFFIX.test(file) ||
  TEST_FOLDER.test(file) ||
  TEST_FILE_NAME.test(path.posix.basename(file)) ||
  TEST_PACKAGES.some((prefix) => file.startsWith(prefix));

/**
 * @description The category of a file. A file under a dot-directory reaches the program only through
 *   an import of build output (`next-env.d.ts` imports `.next/types/*`): it is the framework's, so
 *   the answer never depends on a build having run.
 * @param {string} file - The path from the tree's root.
 * @returns {FileCategory} The category.
 */
export function categoryOfFile(file) {
  if (isForeign(file) || file.split("/").some((part) => part.startsWith("."))) return "external";
  if (file.startsWith(GENERATED_PREFIX)) return "generated";
  if (file.endsWith(".d.ts")) return "decl";
  return isTestNamed(file) ? "test" : categoryOfPlace(file);
}

/**
 * @description Every TypeScript file of the tree, in directory order.
 * @param {string} tree - The tree's root, absolute.
 * @returns {string[]} Absolute paths.
 */
export function listSourceFiles(tree) {
  /** @type {string[]} */
  const files = [];
  const prismaFolder = path.join(tree, PRISMA_FOLDER);
  /** @param {string} folder */
  const visit = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        const isGenerated = entry.name === GENERATED_FOLDER && folder === prismaFolder;
        if (!isGenerated && !isSkippedFolder(entry.name)) visit(full);
      } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  const present = new Set(
    readdirSync(tree, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  );
  for (const folder of SOURCE_FOLDERS) if (present.has(folder)) visit(path.join(tree, folder));
  return files;
}
