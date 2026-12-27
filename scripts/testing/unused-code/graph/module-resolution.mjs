// @ts-check
/**
 * @file module-resolution.mjs
 * @description Resolves every import of the tree to source and never to build output, so the program
 *   is the same whether or not the packages were built. TypeScript resolves first; what it finds
 *   under a `dist` folder of the tree is read from the matching source file, and what it does not
 *   find is looked up among the workspace packages by name. The two Next.js apps resolve with their
 *   own `tsconfig.json` paths.
 * @layer infrastructure
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { categoryOfFile, isForeign, isSkippedFolder } from "./file-categories.mjs";

/** @typedef {{ specifier: string, cat: string, count: number }} UnresolvedImport */
/** @typedef {(file: string) => string} RelativePath */

const PORTALS = ["admin", "client"];
/** How deep under `packages/` a workspace package can sit. */
const PACKAGE_DEPTH = 2;
const PACKAGE_SPECIFIER = /^((?:@[^/]+\/)?[^/@][^/]*)(?:\/(.*))?$/;
/** Files a bundler loads: TypeScript resolves none of them, and no code hides behind one. */
const ASSET = /\.(css|scss|svg|png|jpe?g|gif|webp|json|md|mdx|txt|html)$/;

/** @param {readonly string[]} candidates */
const firstFile = (candidates) => candidates.find((file) => ts.sys.fileExists(file));

/** @param {string} file */
function extensionOf(file) {
  if (file.endsWith(".d.ts")) return ts.Extension.Dts;
  if (file.endsWith(".tsx")) return ts.Extension.Tsx;
  if (file.endsWith(".ts")) return ts.Extension.Ts;
  if (file.endsWith(".json")) return ts.Extension.Json;
  return ts.Extension.Js;
}

/**
 * @param {string} file
 * @returns {ts.ResolvedModuleFull}
 */
const sourceModule = (file) => ({
  resolvedFileName: file,
  extension: extensionOf(file),
  isExternalLibraryImport: false,
});

/**
 * @description The files a specifier can name when it is read as a path to source.
 * @param {string} base - The path the specifier spells, with or without a JavaScript extension.
 * @returns {string[]} Candidates, the exact path first.
 */
function sourceCandidates(base) {
  const bare = base.replace(/\.(js|mjs|cjs|jsx)$/, "");
  return [
    base,
    `${bare}.ts`,
    `${bare}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
}

/**
 * @description The source file a file of build output was built from.
 * @param {string} tree - The tree's root.
 * @param {string} file - The path from the tree's root.
 * @returns {string | undefined} The source file, or undefined when the file is no build output of the
 *   tree or its source is not found.
 */
function sourceOfBuildOutput(tree, file) {
  if (isForeign(file)) return undefined;
  const [, owner, built] = file.match(/^(.*?)\/dist\/(.*)$/) ?? [];
  if (owner === undefined || built === undefined) return undefined;
  const stem = built.replace(/\.d\.ts$/, "").replace(/\.(js|mjs|cjs)$/, "");
  const sources = path.join(tree, owner, "src");
  return firstFile([
    path.join(sources, `${stem}.ts`),
    path.join(sources, `${stem}.tsx`),
    path.join(sources, stem, "index.ts"),
    path.join(tree, owner, `${stem}.ts`),
  ]);
}

/**
 * @description The workspace packages by the name their manifest declares.
 * @param {string} tree - The tree's root.
 * @param {string[]} errors - Receives a manifest that is no JSON.
 * @returns {Map<string, string>} Package name to folder.
 */
function workspacePackages(tree, errors) {
  /** @type {Map<string, string>} */
  const packages = new Map();
  /** @type {(folder: string, depth: number) => void} */
  const scan = (folder, depth) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || isSkippedFolder(entry.name)) continue;
      const candidate = path.join(folder, entry.name);
      const manifest = path.join(candidate, "package.json");
      const text = ts.sys.readFile(manifest);
      if (text !== undefined) {
        try {
          packages.set(JSON.parse(text).name, candidate);
        } catch (error) {
          errors.push(`${manifest}: ${String(error)}`);
        }
      }
      if (depth < PACKAGE_DEPTH) scan(candidate, depth + 1);
    }
  };
  const hasPackages = readdirSync(tree, { withFileTypes: true }).some(
    (entry) => entry.isDirectory() && entry.name === "packages"
  );
  if (hasPackages) scan(path.join(tree, "packages"), 0);
  return packages;
}

/**
 * @typedef {object} ResolutionScope
 * @property {ts.CompilerOptions} options - The options its imports resolve with.
 * @property {ts.ModuleResolutionCache} cache - The cache those options are valid for.
 */

/**
 * @param {string} folder
 * @param {ts.CompilerOptions} options
 * @returns {ResolutionScope}
 */
const scopeOf = (folder, options) => ({
  options,
  cache: ts.createModuleResolutionCache(folder, (name) => name, options),
});

/**
 * @description The resolution scope of each Next.js app that has a `tsconfig.json`.
 * @param {string} tree - The tree's root.
 * @param {string[]} errors - Receives a configuration that is no JSON.
 * @returns {Map<string, ResolutionScope>} App folder name to scope.
 */
function portalScopes(tree, errors) {
  /** @type {Map<string, ResolutionScope>} */
  const scopes = new Map();
  for (const portal of PORTALS) {
    const folder = path.join(tree, "apps", portal);
    const file = path.join(folder, "tsconfig.json");
    const text = ts.sys.readFile(file);
    if (text === undefined) continue;
    const { config, error } = ts.parseConfigFileTextToJson(file, text);
    if (error) errors.push(`${file}: ${ts.flattenDiagnosticMessageText(error.messageText, " ")}`);
    const { include: _include, exclude: _exclude, ...rest } = config ?? {};
    const parsed = ts.parseJsonConfigFileContent(
      { ...rest, files: [] },
      ts.sys,
      folder,
      undefined,
      file
    );
    const options = {
      ...parsed.options,
      customConditions: ["development"],
      noEmit: true,
      incremental: false,
      allowJs: false,
    };
    scopes.set(portal, scopeOf(folder, options));
  }
  return scopes;
}

/**
 * @description Builds the import resolver of one program.
 * @param {object} context
 * @param {string} context.tree - The tree's root.
 * @param {ts.CompilerOptions} context.options - The program's options.
 * @param {ts.CompilerHost} context.host - The program's host.
 * @param {RelativePath} context.relative - The path of a file from the tree's root.
 * @param {string[]} context.errors - Receives what could not be read.
 * @returns {{
 *   resolveModuleNameLiterals: NonNullable<ts.CompilerHost["resolveModuleNameLiterals"]>,
 *   unresolvedImports: () => UnresolvedImport[],
 * }} The host's hook, and the imports nothing resolved, by the category of the file that holds them.
 */
export function createModuleResolver({ tree, options, host, relative, errors }) {
  const packages = workspacePackages(tree, errors);
  const portals = portalScopes(tree, errors);
  const treeScope = scopeOf(tree, options);
  /** @type {Map<string, UnresolvedImport>} */
  const unresolved = new Map();

  /** @param {string} specifier */
  const inWorkspace = (specifier) => {
    const [, name, inner] = specifier.match(PACKAGE_SPECIFIER) ?? [];
    const folder = name === undefined ? undefined : packages.get(name);
    if (folder === undefined) return undefined;
    if (!inner) {
      return firstFile([
        path.join(folder, "src", "index.ts"),
        path.join(folder, "src", "index.tsx"),
      ]);
    }
    return firstFile([
      ...sourceCandidates(path.join(folder, "src", inner)),
      ...sourceCandidates(path.join(folder, inner)),
    ]);
  };

  /** @type {(specifier: string, importer: string) => void} */
  const noteUnresolved = (specifier, importer) => {
    if (ASSET.test(specifier)) return;
    const cat = categoryOfFile(importer);
    const key = `${cat}\t${specifier}`;
    const known = unresolved.get(key);
    if (known) known.count++;
    else unresolved.set(key, { specifier, cat, count: 1 });
  };

  /** @type {(found: ts.ResolvedModuleFull) => ts.ResolvedModuleFull} */
  const asSource = (found) => {
    const file = relative(found.resolvedFileName);
    const source = sourceOfBuildOutput(tree, file);
    if (source) return sourceModule(source);
    return isForeign(file) ? found : { ...found, isExternalLibraryImport: false };
  };

  /** @type {(specifier: string, from: string, mode: ts.ResolutionMode) => ts.ResolvedModuleFull | undefined} */
  const resolve = (specifier, from, mode) => {
    const importer = relative(from);
    const portal = importer.match(/^apps\/(admin|client)\//)?.[1];
    if (portal && specifier.startsWith("@/")) {
      const aliased = firstFile(
        sourceCandidates(path.join(tree, "apps", portal, specifier.slice(2)))
      );
      if (aliased) return sourceModule(aliased);
    }
    const scope = (portal && portals.get(portal)) || treeScope;
    const { resolvedModule } = ts.resolveModuleName(
      specifier,
      from,
      scope.options,
      host,
      scope.cache,
      undefined,
      mode
    );
    if (resolvedModule) return asSource(resolvedModule);
    const inPackage = inWorkspace(specifier);
    if (inPackage) return asSource(sourceModule(inPackage));
    noteUnresolved(specifier, importer);
    return undefined;
  };

  return {
    resolveModuleNameLiterals: (literals, containingFile, _redirect, compilerOptions, sourceFile) =>
      literals.map((literal) => ({
        resolvedModule: resolve(
          literal.text,
          containingFile,
          ts.getModeForUsageLocation(sourceFile, literal, compilerOptions)
        ),
      })),
    unresolvedImports: () => [...unresolved.values()],
  };
}
