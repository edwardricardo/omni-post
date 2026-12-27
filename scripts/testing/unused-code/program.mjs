// @ts-check
/**
 * @file program.mjs
 * @description One TypeScript program over the source of a whole tree, which every detector of the
 *   unused-code gate shares. It is built from source alone: no emitted file, no installed build of a
 *   workspace package and no environment file is read, so a tree that was never built gives the same
 *   program as one that was.
 *
 *   One program and not one per package, because a declaration is unused only when no file of any
 *   package names it.
 *
 *   What could not be read is collected in `errors` and never thrown away: a program with errors is
 *   a program that saw less than the tree holds.
 * @layer infrastructure
 */
import path from "node:path";
import ts from "typescript";
import { hoistAmbientImports } from "./graph/ambient-imports.mjs";
import { categoryOfFile, isForeign, listSourceFiles } from "./graph/file-categories.mjs";
import { createModuleResolver } from "./graph/module-resolution.mjs";

/** @typedef {import("./graph/file-categories.mjs").FileCategory} FileCategory */
/** @typedef {import("./graph/module-resolution.mjs").UnresolvedImport} UnresolvedImport */

/**
 * @typedef {object} TreeProgram
 * @property {typeof ts} ts - The compiler the program was built with.
 * @property {string} tree - The tree's root, absolute.
 * @property {ts.Program} program - The program.
 * @property {ts.TypeChecker} checker - Its type checker.
 * @property {ts.SourceFile[]} repoFiles - The files the repository owns, generated code left out.
 * @property {(file: string) => FileCategory} categoryOf - The category of a path from the tree's root.
 * @property {(fileName: string) => string} relative - The path of a file from the tree's root.
 * @property {(sourceFile: ts.SourceFile, position: number) => number} lineOf - A position's line, from 1.
 * @property {UnresolvedImport[]} unresolvedImports - Imports that resolve to no file.
 * @property {string[]} errors - What could not be read.
 */

const BASE_CONFIG = "tsconfig.base.json";
/** TypeScript's complaint about the empty `files` list the options are read with. */
const EMPTY_FILE_LIST = 18002;

/**
 * @description The compiler options of the program: the tree's own, without emit and with one set of
 *   libraries for server and browser code.
 * @param {string} tree - The tree's root.
 * @param {string[]} errors - Receives what the configuration could not give.
 * @returns {ts.CompilerOptions} The options.
 */
function programOptions(tree, errors) {
  const file = path.join(tree, BASE_CONFIG);
  const { config, error } = ts.readConfigFile(file, ts.sys.readFile);
  const { include: _include, ...rest } = config ?? {};
  const parsed = ts.parseJsonConfigFileContent(
    { ...rest, files: [] },
    ts.sys,
    tree,
    undefined,
    file
  );
  const problems = [
    ...(error ? [error] : []),
    ...parsed.errors.filter(({ code }) => code !== EMPTY_FILE_LIST),
  ];
  for (const { messageText } of problems) {
    errors.push(`${BASE_CONFIG}: ${ts.flattenDiagnosticMessageText(messageText, " ")}`);
  }
  return {
    ...parsed.options,
    noEmit: true,
    allowJs: false,
    checkJs: false,
    incremental: false,
    composite: false,
    declaration: false,
    jsx: ts.JsxEmit.Preserve,
    skipLibCheck: true,
    types: ["node"],
    lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    customConditions: ["development"],
  };
}

/**
 * @description Makes a host read the tree's declaration files with their ambient imports hoisted.
 * @param {ts.CompilerHost} host - The host to change.
 * @param {(fileName: string) => string} relative - The path of a file from the tree's root.
 */
function readAmbientImports(host, relative) {
  const readSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    if (fileName.endsWith(".d.ts") && !isForeign(relative(fileName))) {
      const hoisted = hoistAmbientImports(ts.sys.readFile(fileName) ?? "");
      if (hoisted) return ts.createSourceFile(fileName, hoisted, languageVersion, true);
    }
    return readSourceFile(fileName, languageVersion, onError, shouldCreate);
  };
}

/**
 * @description Builds the program of a tree.
 * @param {string} tree - The tree's root.
 * @returns {TreeProgram} The program and what the detectors read it with.
 */
export function buildProgram(tree) {
  const root = path.resolve(tree);
  /** @type {string[]} */
  const errors = [];
  /** @type {(fileName: string) => string} */
  const relative = (fileName) => path.relative(root, fileName).split(path.sep).join("/");

  const options = programOptions(root, errors);
  const host = ts.createCompilerHost(options, true);
  readAmbientImports(host, relative);
  const resolver = createModuleResolver({ tree: root, options, host, relative, errors });
  host.resolveModuleNameLiterals = resolver.resolveModuleNameLiterals;

  const rootNames = listSourceFiles(root);
  const program = ts.createProgram({ rootNames, options, host });
  for (const file of rootNames) {
    if (!program.getSourceFile(file)) errors.push(`${relative(file)}: not in the program`);
  }

  const repoFiles = program.getSourceFiles().filter(({ fileName }) => {
    const category = categoryOfFile(relative(fileName));
    return category !== "external" && category !== "generated";
  });
  // the parser recovers from a syntax error by dropping text, and what it drops names nothing
  for (const file of repoFiles) {
    if (program.getSyntacticDiagnostics(file).length > 0) {
      errors.push(`${relative(file.fileName)}: has a syntax error`);
    }
  }

  return {
    ts,
    tree: root,
    program,
    checker: program.getTypeChecker(),
    repoFiles,
    categoryOf: categoryOfFile,
    relative,
    lineOf: (sourceFile, position) => sourceFile.getLineAndCharacterOfPosition(position).line + 1,
    unresolvedImports: resolver.unresolvedImports(),
    errors,
  };
}
