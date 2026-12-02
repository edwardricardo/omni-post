/**
 * @file ruleFixtures.ts
 * @description The invalid snippets of each rule of the errors plugin, read by every other rule's
 *              suite as valid code: one shape is one rule's, so no node is reported by two rules.
 *              A snippet here is a whole file read under the default filename and the default
 *              options, and each rule's own suite holds the reports it expects of it.
 * @layer infrastructure
 */

/** Sources `errors/no-inline-error` reports, one per shape it reads. */
export const NO_INLINE_ERROR_SITES: readonly string[] = [
  "new UseCaseError(MESSAGES.x, USE_CASE_ERRORS.CONFLICT);",
  'throw new errors.AppError(code, 409, "text");',
  "class Failure extends Error {}",
  "class First extends globalThis.Error {}",
  'ProviderError.notFound("Channel");',
  "const E = UseCaseError;",
  'UseCaseError.of({ code: "X" });',
  'const LOCAL_ERRORS = defineErrors("local", {});',
  'import { err } from "@shared/types"; err("USER_NOT_FOUND");',
  "this.sendError(ctx, 400, 'text');",
  "reply.status(404).send(x);",
];

/** Sources `errors/no-runtime-error` reports, one per shape it reads. */
export const NO_RUNTIME_ERROR_SITES: readonly string[] = [
  'throw new Error("x");',
  'throw Error("x");',
  'new globalThis.Error("x");',
  'const rejected = Promise.reject(new TypeError("x"));',
  'const fail = () => new RangeError("x");',
  'import { COMMON_ERRORS } from "@shared/types"; RegisteredError.of(COMMON_ERRORS.INTERNAL_ERROR, { cause: new SyntaxError("x") });',
  "throw Error`x`;",
  'new AggregateError([new URIError("x")], "y");',
];
