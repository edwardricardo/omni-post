// @ts-check
/**
 * @file callers.mjs
 * @description Finds every place the portals, the UI package and the workers may call the API: a
 *   path given to a call, directly, through a helper or as a property of an options object, and a
 *   JSX attribute that carries the proxy prefix. A path no call takes, a constant or a navigation,
 *   is no caller.
 * @layer infrastructure
 */
import ts from "typescript";
import { apiPathOf, withoutOrigin } from "./addresses.mjs";
import { foldAll, foldProperty } from "./folding.mjs";
import { isHelperTemplate, methodsThroughHelper, requestThroughHelper } from "./helpers.mjs";
import { UNKNOWN_METHOD } from "./pattern.mjs";
import { calleeName, isStringExpression, memberName, verbOfCall } from "./syntax.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./parameters.mjs").Reading} Reading */
/** @typedef {import("./methods.mjs").Call} Call */
/** @typedef {import("./addresses.mjs").ApiPath} ApiPath */

/**
 * @typedef {object} CallSite One path at one place.
 * @property {string} file - The file.
 * @property {number} line - The line of the path.
 * @property {string} path - The path of the API, a hole for each piece nothing read.
 * @property {readonly string[]} methods - The methods it may use, only `*` when unknown.
 * @property {boolean} isRequest - False when the call that takes the path may be no request.
 * @property {string} callee - The name of the call that takes it.
 */

const CALLER_FOLDERS = ["apps/client/", "apps/admin/", "packages/ui/src/", "apps/workers/"];
/** Calls of the framework that move the browser or its cache: they name pages, never the API. */
const NAVIGATION = new Set([
  "redirect",
  "permanentRedirect",
  "push",
  "replace",
  "prefetch",
  "revalidatePath",
  "revalidateTag",
  "notFound",
  "rewrite",
  "assign",
]);
const REQUEST_CLASS = /^(EventSource|Request|WebSocket)$/;
const GET_BY_DEFAULT = new Set(["fetch", "EventSource", "Request"]);
/** Collections whose `get` and `delete` look like a client's. */
const COLLECTION_TYPE = /Map<|Set<|URLSearchParams|Headers|FormData|Cookie/;

/**
 * @description Every place a caller of the API names a path.
 * @param {TreeProgram} program - The program.
 * @param {Reading} reading - The reading.
 * @param {readonly string[]} proxyPrefixes - The portals' prefixes.
 * @returns {CallSite[]} The sites, in the order of the source, each once.
 */
export function readCallSites({ repoFiles, relative, lineOf }, reading, proxyPrefixes) {
  /** @type {Map<string, CallSite>} */
  const sites = new Map();
  for (const sourceFile of repoFiles) {
    const file = relative(sourceFile.fileName);
    if (!CALLER_FOLDERS.some((folder) => file.startsWith(folder))) continue;
    /** @param {ts.Node} node */
    const visit = (node) => {
      for (const { at, ...found } of sitesOfNode(reading, node, proxyPrefixes)) {
        const line = lineOf(sourceFile, at.getStart(sourceFile));
        const methods = found.methods.includes(UNKNOWN_METHOD)
          ? [UNKNOWN_METHOD]
          : found.methods.toSorted();
        const key = JSON.stringify([file, line, found.path, methods, found.isRequest]);
        if (!sites.has(key)) sites.set(key, { ...found, methods, file, line });
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return [...sites.values()];
}

/** @typedef {Omit<CallSite, "file" | "line"> & { at: ts.Node }} FoundPath */

/**
 * @param {Reading} reading
 * @param {ts.Node} node
 * @param {readonly string[]} proxyPrefixes
 * @returns {FoundPath[]}
 */
function sitesOfNode(reading, node, proxyPrefixes) {
  if (ts.isCallExpression(node) || isRequestObject(node)) {
    const positions = [...(node.arguments ?? []).keys()];
    return [
      ...positions.flatMap((position) => pathsOfArgument(reading, node, position, proxyPrefixes)),
      ...positions.flatMap((position) => pathsOfOptions(reading, node, position, proxyPrefixes)),
    ];
  }
  return isStringExpression(reading.checker, node)
    ? pathsOfAttribute(reading, node, proxyPrefixes)
    : [];
}

/**
 * @param {ts.Node} node
 * @returns {node is ts.NewExpression}
 */
const isRequestObject = (node) =>
  ts.isNewExpression(node) &&
  ts.isIdentifier(node.expression) &&
  REQUEST_CLASS.test(node.expression.text);

/**
 * @description The paths an argument carries as a string.
 * @param {Reading} reading - The reading.
 * @param {Call} call - The call.
 * @param {number} position - The argument's position.
 * @param {readonly string[]} proxyPrefixes - The portals' prefixes.
 * @returns {FoundPath[]} The paths.
 */
function pathsOfArgument(reading, call, position, proxyPrefixes) {
  const at = call.arguments?.[position];
  const callee = calleeName(call);
  if (!at || NAVIGATION.has(callee) || isHelperTemplate(reading, at)) return [];
  const verb = position === 0 ? verbOfCall(call) : undefined;
  return (foldAll(reading, at) ?? []).flatMap((text) => {
    const handed = { call, position, path: text };
    const request = requestThroughHelper(reading, handed);
    const built = (request?.paths ?? []).map(withoutOrigin).filter((path) => path.startsWith("/"));
    const helper = built.length > 0 ? request : undefined;
    const methods = (verb ? [verb] : methodsThroughHelper(reading, handed, helper)) ?? [
      GET_BY_DEFAULT.has(callee) ? "GET" : UNKNOWN_METHOD,
    ];
    return apiPaths(helper ? built : [text], proxyPrefixes).map(({ path, throughProxy }) => ({
      at,
      path,
      methods,
      callee,
      isRequest: helper !== undefined || takesRequest(reading, call, verb, throughProxy),
    }));
  });
}

/**
 * @description Whether a call that is no helper of the repository sends the path it takes.
 * @param {Reading} reading - The reading.
 * @param {Call} call - The call.
 * @param {string | undefined} verb - The method its name gives.
 * @param {boolean} throughProxy - Whether the path carries the proxy prefix.
 * @returns {boolean} True for `fetch`, a request object, a client's verb, and any call that takes a
 *   path of the proxy, which only the API answers.
 */
function takesRequest({ checker }, call, verb, throughProxy) {
  const { expression } = call;
  if (ts.isIdentifier(expression) && (expression.text === "fetch" || ts.isNewExpression(call))) {
    return true;
  }
  if (!verb || !ts.isPropertyAccessExpression(expression)) return throughProxy;
  const receiver = checker.getTypeAtLocation(expression.expression);
  return !COLLECTION_TYPE.test(checker.typeToString(receiver));
}

/**
 * @description The paths an options object carries in its properties to a helper that reads them.
 * @param {Reading} reading - The reading.
 * @param {Call} call - The call.
 * @param {number} position - The argument's position.
 * @param {readonly string[]} proxyPrefixes - The portals' prefixes.
 * @returns {FoundPath[]} The paths.
 */
function pathsOfOptions(reading, call, position, proxyPrefixes) {
  const options = call.arguments?.[position];
  if (!options || !ts.isObjectLiteralExpression(options)) return [];
  const hasSpread = options.properties.some(ts.isSpreadAssignment);
  return options.properties.flatMap((member) => {
    const property = memberName(member);
    if (property === undefined) return [];
    const at = ts.isPropertyAssignment(member) ? member.initializer : member;
    return (foldProperty(reading, options, property) ?? []).flatMap((text) => {
      const handed = { call, position, property, path: text };
      const request = requestThroughHelper(reading, handed);
      if (!request) return [];
      const methods = methodsThroughHelper(reading, handed, request, hasSpread) ?? [UNKNOWN_METHOD];
      const callee = calleeName(call);
      return apiPaths(request.paths, proxyPrefixes).map(({ path }) => ({
        at,
        path,
        methods,
        callee,
        isRequest: true,
      }));
    });
  });
}

/**
 * @description The paths a JSX attribute makes the browser ask for: a link, an image, a download or
 *   a form. Only the proxy prefix tells them from a navigation to a page.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} text - A string expression.
 * @param {readonly string[]} proxyPrefixes - The portals' prefixes.
 * @returns {FoundPath[]} The paths; none when the string is in no JSX.
 */
function pathsOfAttribute(reading, text, proxyPrefixes) {
  const { parent } = text;
  if (!ts.isJsxAttribute(parent) && !ts.isJsxExpression(parent)) return [];
  const holder = ts.isJsxAttribute(parent) ? parent : parent.parent;
  const methods = ts.isJsxAttribute(holder) ? methodsOfAttribute(holder) : ["GET"];
  return apiPaths(foldAll(reading, text) ?? [], proxyPrefixes)
    .filter(({ throughProxy }) => throughProxy)
    .map(({ path }) => ({ at: text, path, methods, callee: "jsx", isRequest: true }));
}

/**
 * @param {ts.JsxAttribute} attribute
 * @returns {string[]} The methods of the request the attribute makes.
 */
function methodsOfAttribute({ name, parent }) {
  if (!isNamed(name, "action") && !isNamed(name, "formAction")) return ["GET"];
  const method = parent.properties.find(
    /** @returns {property is ts.JsxAttribute} */
    (property) => ts.isJsxAttribute(property) && isNamed(property.name, "method")
  );
  if (!method) return ["GET"];
  const { initializer } = method;
  return initializer && ts.isStringLiteral(initializer)
    ? [initializer.text.toUpperCase()]
    : [UNKNOWN_METHOD];
}

/**
 * @param {ts.JsxAttributeName} name
 * @param {string} text
 * @returns {boolean}
 */
const isNamed = (name, text) => ts.isIdentifier(name) && name.text === text;

/**
 * @param {readonly string[]} addresses
 * @param {readonly string[]} proxyPrefixes
 * @returns {ApiPath[]} The addresses that name a path of the API.
 */
const apiPaths = (addresses, proxyPrefixes) =>
  addresses.flatMap((address) => apiPathOf(address, proxyPrefixes) ?? []);
