// @ts-check
/**
 * @file registrations.mjs
 * @description Reads the routes the API registers from its source: every `app.get(path, …)` and
 *   `app.route({ method, url })` on a server instance, under each prefix that leads to the
 *   statement around it through `app.register(plugin, { prefix })`. Nothing is started: a method or
 *   a path that cannot be read is an error, because its route would otherwise be missed.
 * @layer infrastructure
 */
import ts from "typescript";
import { isDeployed } from "../graph/file-categories.mjs";
import { foldFirst } from "./folding.mjs";
import { groupBy } from "./grouping.mjs";
import { HOLE } from "./pattern.mjs";
import { assignedValue, calleeName, referencedSymbol, verbOfCall } from "./syntax.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./parameters.mjs").Reading} Reading */
/** @typedef {ts.CallExpression & { expression: ts.PropertyAccessExpression }} MethodCall */

/**
 * @typedef {object} RegisteredRoute
 * @property {string} method - The method, `ALL` for a route of every method.
 * @property {string} path - The full path as the route table writes it: `/posts/{id}`.
 * @property {string} file - The file that registers it.
 * @property {number} line - The line of the registration.
 * @property {string} handler - Where the handler is, `file:first-last`; empty without one.
 * @property {boolean} hidden - Whether its schema keeps it out of the API's description.
 */

/**
 * @typedef {object} Registration
 * @property {string[]} methods
 * @property {string} path The path as written, before any prefix.
 * @property {string} statement The statement of the file the registration is in.
 * @property {string} file
 * @property {number} line
 * @property {string} handler
 * @property {boolean} hidden
 */

/**
 * @typedef {object} PluginUse One `register` call.
 * @property {string} from The statement that registers the plugin.
 * @property {string} to The statement that declares it.
 * @property {string} prefix
 */

const API_SOURCE = "apps/api/src/";
/** The method of a registration nothing could read. */
const UNREAD_METHOD = "?";
/** How the types that can register a route print, whatever type provider a file adds to them. */
const SERVER_TYPE =
  /Fastify(Instance|Typebox|Zod|Plugin)|FastifyBaseLogger, *FastifyTypeProvider|ZodTypeProvider|TypeBoxTypeProvider/;

/**
 * @description The routes the API registers, one per method, path and prefix.
 * @param {TreeProgram} program - The program.
 * @param {Reading} reading - The reading.
 * @returns {{ routes: RegisteredRoute[], errors: string[] }} The routes, and each registration
 *   whose method or path could not be read.
 */
export function readRoutes(program, reading) {
  /** @type {Registration[]} */
  const registrations = [];
  /** @type {PluginUse[]} */
  const pluginUses = [];
  /** @type {string[]} */
  const unreadCalls = [];
  for (const sourceFile of program.repoFiles) {
    const file = program.relative(sourceFile.fileName);
    if (!file.startsWith(API_SOURCE) || !isDeployed(program.categoryOf(file))) continue;
    const { calls, unread } = serverCalls(sourceFile, reading);
    for (const call of unread) {
      const line = program.lineOf(sourceFile, call.getStart(sourceFile));
      unreadCalls.push(`${file}:${line}: the method of the route cannot be read`);
    }
    for (const call of calls) {
      if (calleeName(call) === "register")
        pluginUses.push(...readPluginUse(program, reading, call));
      else registrations.push(readRegistration(program, reading, call));
    }
  }
  const prefixesOf = prefixReader(pluginUses);
  return {
    routes: registrations.flatMap((registration) =>
      [...prefixesOf(registration.statement)].flatMap((prefix) => routesUnder(prefix, registration))
    ),
    errors: [
      ...(registrations.length > 0 ? [] : [`${API_SOURCE}: no route registration was found`]),
      ...registrations.flatMap(unreadParts),
      ...unreadCalls,
    ],
  };
}

/**
 * @param {string} prefix
 * @param {Registration} registration
 * @returns {RegisteredRoute[]}
 */
function routesUnder(prefix, { methods, path, file, line, handler, hidden }) {
  // A plugin's own root answers at its prefix, without a slash after it.
  const joined = (prefix && path === "/" ? prefix : prefix + path) || "/";
  const tablePath = joined.replace(/:([A-Za-z0-9_]+)(\([^)]*\))?/g, "{$1}").replaceAll("*", "{*}");
  return methods.map((method) => ({ method, path: tablePath, file, line, handler, hidden }));
}

/**
 * @param {Registration} registration
 * @returns {string[]}
 */
function unreadParts({ methods, path, file, line }) {
  const isMethodUnread = methods.length === 0 || methods.includes(UNREAD_METHOD);
  return [...(isMethodUnread ? ["method"] : []), ...(path.includes(HOLE) ? ["path"] : [])].map(
    (part) => `${file}:${line}: the ${part} of the route cannot be read`
  );
}

/**
 * @param {ts.SourceFile} sourceFile
 * @param {Reading} reading
 * @returns {{ calls: MethodCall[], unread: ts.CallExpression[] }} The calls that register something
 *   on a server instance, and those that name what they call by an index (`app[verb](…)`).
 */
function serverCalls(sourceFile, { checker }) {
  /** @type {MethodCall[]} */
  const calls = [];
  /** @type {ts.CallExpression[]} */
  const unread = [];
  /** @param {ts.Expression} receiver */
  const isServer = (receiver) =>
    SERVER_TYPE.test(checker.typeToString(checker.getTypeAtLocation(receiver)));
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isElementAccessExpression(node.expression) &&
      isServer(node.expression.expression)
    ) {
      unread.push(node);
    }
    if (isMethodCall(node) && node.arguments.length > 0) {
      const name = calleeName(node);
      const registers = verbOfCall(node) !== undefined || name === "route" || name === "register";
      if (registers && isServer(node.expression.expression)) calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { calls, unread };
}

/**
 * @param {ts.Node} node
 * @returns {node is MethodCall}
 */
const isMethodCall = (node) =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression);

/**
 * @param {TreeProgram} program
 * @param {Reading} reading
 * @param {MethodCall} call
 * @returns {Registration}
 */
function readRegistration(program, reading, call) {
  const sourceFile = call.getSourceFile();
  const { methods, path, options, handler } = readSignature(reading, call);
  return {
    methods: methods.map((method) => method.toUpperCase()),
    path: (path && foldFirst(reading, path)) ?? HOLE,
    statement: statementKey(program, call),
    file: program.relative(sourceFile.fileName),
    line: program.lineOf(sourceFile, call.getStart(sourceFile)),
    handler: handler ? spanOf(program, handler) : "",
    hidden:
      assignedValue(assignedValue(options, "schema"), "hide")?.kind === ts.SyntaxKind.TrueKeyword,
  };
}

/**
 * @description The parts of a registration, from either of its two forms.
 * @param {Reading} reading - The reading.
 * @param {MethodCall} call - The registration.
 * @returns {{ methods: string[], path?: ts.Expression | undefined, options?: ts.Expression |
 *   undefined, handler?: ts.Expression | undefined }} The parts found.
 */
function readSignature(reading, call) {
  const [first, second] = call.arguments;
  const verb = verbOfCall(call);
  if (verb) {
    return {
      methods: [verb],
      path: first,
      options: call.arguments.length > 2 ? second : undefined,
      handler: call.arguments.length > 1 ? call.arguments.at(-1) : undefined,
    };
  }
  const method = assignedValue(first, "method");
  const named = method && ts.isArrayLiteralExpression(method) ? [...method.elements] : [method];
  return {
    methods: named.flatMap((name) => (name ? [readMethod(reading, name)] : [])),
    path: assignedValue(first, "url") ?? assignedValue(first, "path"),
    options: first,
    handler: assignedValue(first, "handler"),
  };
}

/**
 * @param {Reading} reading
 * @param {ts.Expression} name
 * @returns {string}
 */
function readMethod(reading, name) {
  const method = foldFirst(reading, name);
  return method === undefined || method.includes(HOLE) ? UNREAD_METHOD : method;
}

/**
 * @param {TreeProgram} program
 * @param {Reading} reading
 * @param {MethodCall} call
 * @returns {PluginUse[]} One use, or none when the plugin's declaration is not found.
 */
function readPluginUse(program, reading, call) {
  const [plugin, options] = call.arguments;
  const declaration = plugin && pluginDeclaration(reading, plugin);
  if (!declaration) return [];
  const prefix = assignedValue(options, "prefix");
  return [
    {
      from: statementKey(program, call),
      to: statementKey(program, declaration),
      prefix: prefix ? (foldFirst(reading, prefix) ?? HOLE) : "",
    },
  ];
}

/**
 * @param {Reading} reading
 * @param {ts.Expression} plugin
 * @returns {ts.Node | undefined} The function written in the call, or the declaration it names,
 *   through the wrappers that receive it.
 */
function pluginDeclaration(reading, plugin) {
  const [wrapped] = ts.isCallExpression(plugin) ? plugin.arguments : [];
  if (wrapped) return pluginDeclaration(reading, wrapped);
  if (ts.isArrowFunction(plugin) || ts.isFunctionExpression(plugin)) return plugin;
  const symbol = referencedSymbol(reading.checker, plugin);
  return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
}

/**
 * @param {TreeProgram} program
 * @param {ts.Node} node
 * @returns {string} The file and line of the statement of the file that holds the node.
 */
function statementKey(program, node) {
  let statement = node;
  while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent;
  const sourceFile = statement.getSourceFile();
  const line = program.lineOf(sourceFile, statement.getStart(sourceFile));
  return `${program.relative(sourceFile.fileName)}:${line}`;
}

/**
 * @param {TreeProgram} program
 * @param {ts.Node} node
 * @returns {string} The file of a node with its first and last lines.
 */
function spanOf({ relative, lineOf }, node) {
  const sourceFile = node.getSourceFile();
  const first = lineOf(sourceFile, node.getStart(sourceFile));
  return `${relative(sourceFile.fileName)}:${first}-${lineOf(sourceFile, node.end)}`;
}

/**
 * @description Reads the prefixes a statement is registered under, from the statements nothing
 *   registers down the `register` calls. A statement that registers a plugin written inside itself
 *   leads back to itself, which adds no prefix.
 * @param {readonly PluginUse[]} pluginUses - The `register` calls.
 * @returns {(statement: string) => ReadonlySet<string>} The full prefixes of a statement.
 */
function prefixReader(pluginUses) {
  const usesOf = groupBy(pluginUses, ({ to }) => to);
  /** @type {Map<string, Set<string>>} */
  const known = new Map();
  /** @type {Set<string>} */
  const open = new Set();
  /**
   * @param {string} statement
   * @returns {ReadonlySet<string>}
   */
  const prefixesOf = (statement) => {
    const found = known.get(statement);
    if (found) return found;
    if (open.has(statement)) return new Set([""]);
    open.add(statement);
    const uses = usesOf.get(statement);
    const prefixes = new Set(
      uses
        ? uses.flatMap(({ from, prefix }) => [...prefixesOf(from)].map((outer) => outer + prefix))
        : [""]
    );
    open.delete(statement);
    known.set(statement, prefixes);
    return prefixes;
  };
  return prefixesOf;
}
