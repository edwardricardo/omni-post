// @ts-check
/**
 * @file addresses.mjs
 * @description Turns an address a caller writes into a path of the API: the origin nothing could
 *   read, the portals' proxy prefix, the query string and the fragment are dropped. The prefix is
 *   read from the portals' own HTTP clients, so a portal that moves its proxy is followed.
 * @layer infrastructure
 */
import ts from "typescript";
import { foldFirst } from "./folding.mjs";
import { HOLE } from "./pattern.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./parameters.mjs").Reading} Reading */

/**
 * @typedef {object} ApiPath
 * @property {string} path - The path, starting with a slash.
 * @property {boolean} throughProxy - Whether the address carried a portal's proxy prefix.
 */

const PORTAL_CLIENT = /^apps\/(client|admin)\/lib\/api\/clients\/(request|http)\.ts$/;
const PREFIX_NAME = /PROXY_BASE|API_BASE/;

/**
 * @description The prefixes the portals' HTTP clients put before a path of the API.
 * @param {TreeProgram} program - The program.
 * @param {Reading} reading - The reading.
 * @returns {string[]} Each prefix once.
 */
export function readProxyPrefixes({ repoFiles, relative }, reading) {
  /** @type {Set<string>} */
  const prefixes = new Set();
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isIdentifier(node.name) &&
      PREFIX_NAME.test(node.name.text)
    ) {
      const prefix = foldFirst(reading, node.initializer);
      if (prefix?.startsWith("/")) prefixes.add(prefix);
    }
    ts.forEachChild(node, visit);
  };
  for (const file of repoFiles) if (PORTAL_CLIENT.test(relative(file.fileName))) visit(file);
  return [...prefixes];
}

/**
 * @description The address without the unread origin in front of its path.
 * @param {string} address - The address.
 * @returns {string} The path, or the address as it is when no path follows a hole.
 */
export const withoutOrigin = (address) =>
  address.startsWith(`${HOLE}/`) ? address.slice(HOLE.length) : address;

/**
 * @description The path of the API an address names.
 * @param {string} address - The address, as folded from the source.
 * @param {readonly string[]} proxyPrefixes - The portals' prefixes.
 * @returns {ApiPath | undefined} The path; undefined for text that is no path of this origin.
 */
export function apiPathOf(address, proxyPrefixes) {
  let path = withoutOrigin(address);
  if (!path.startsWith("/") || path.startsWith("//")) return undefined;
  let throughProxy = false;
  for (const prefix of proxyPrefixes) {
    if (path !== prefix && !path.startsWith(`${prefix}/`)) continue;
    path = path.slice(prefix.length) || "/";
    throughProxy = true;
  }
  path = path.replace(/[?#].*$/s, "");
  // An identifier that folds to an empty text leaves an empty segment, which stands for any value.
  while (/.\/\//.test(path)) path = path.replace(/(.)\/\//, `$1/${HOLE}/`);
  return { path, throughProxy };
}
