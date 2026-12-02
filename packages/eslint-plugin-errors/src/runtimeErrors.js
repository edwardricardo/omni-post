// @ts-check
/**
 * @file runtimeErrors.js
 * @description The runtime's own error classes: the one list both rules of the plugin start from.
 *   `errors/no-runtime-error` reports a construction of one of them, and `errors/no-inline-error`
 *   reads them as no error class of the tree, so the two report complementary shapes and no node
 *   is reported by both. Each rule takes the list as its default `runtimeErrors` option, and the
 *   sites gate holds the configured value of both to one constant of
 *   `scripts/testing/lib/error-scope.mjs`.
 * @layer infrastructure
 */

/** The error classes the ECMAScript specification defines: `Error`, its six native kinds, and `AggregateError`. */
export const RUNTIME_ERROR_CLASSES = Object.freeze([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
]);
