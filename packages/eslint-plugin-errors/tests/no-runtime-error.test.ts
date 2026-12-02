/**
 * @file no-runtime-error.test.ts
 * @description RuleTester suite for `errors/no-runtime-error`. A runtime error class constructed
 *              at a site carries a text written there and no registered code, so neither a log nor
 *              a front can look its failure up. The invalid cases are every construction the rule
 *              reads: `new` and a plain call of each of the eight runtime classes, bare or read on
 *              `globalThis` (a computed key the source fixes included), through any TypeScript
 *              type wrapper or optional chain, and a tagged template, wherever the value goes:
 *              raised, rejected, returned by a factory, passed as a cause or nested in another
 *              construction, a site of the other rule included, where only the construction is
 *              reported. A callee that chooses its class (a conditional, a logical expression, a
 *              sequence, an `await`, nested) is one construction, reported once when a choice is a
 *              runtime class, and the object of a member read is read the same way when a choice
 *              of it is `globalThis`. A type named like the class, a type parameter, an ambient declaration of
 *              it, a global augmentation and a type-only import do not hide the runtime's class;
 *              an enum and an import-equals of a value do.
 *
 *              The valid cases are what the rule must not mistake for a construction: the
 *              registry path, `Error.captureStackTrace`, `instanceof`, every type position, a
 *              class that extends a runtime class (the other rule's shape) and its `super` call, a
 *              name that only resembles one, and a file whose own value declaration shadows the
 *              name, as the two portals' `error.tsx` components do. What the rule does not see is
 *              pinned as valid too, so a change that starts or stops seeing it is a decision: a
 *              class read from an object other than `globalThis`, an alias, a key computed at run
 *              time, an assignment, an element, a function's result, a member read on the class,
 *              a `yield` and a class expression that extends a runtime class. The option replaces its default
 *              and nothing else is accepted. Every snippet the other rule reports is valid here,
 *              and both rules on one file report each shape once.
 * @layer infrastructure
 */
import { Linter, RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";
import plugin from "../src/index.js";
import rule from "../src/rules/no-runtime-error.js";
import { NO_INLINE_ERROR_SITES, NO_RUNTIME_ERROR_SITES } from "./ruleFixtures.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: "module" },
});

const lines = (...source: string[]): string => source.join("\n");
const construction = (name: string, line = 1) => ({
  messageId: "construction",
  data: { name },
  line,
});

/** The eight error classes of the ECMAScript specification, written out so the list is pinned. */
const RUNTIME_CLASSES = [
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
];

const IMPORT_COMMON = 'import { COMMON_ERRORS } from "@shared/types";';

ruleTester.run("no-runtime-error: construction", rule, {
  valid: [
    lines(
      IMPORT_COMMON,
      "throw RegisteredError.of(COMMON_ERRORS.NOT_FOUND);",
      "const failure = UseCaseError.of(COMMON_ERRORS.CONFLICT, { cause });",
      "RegisteredError.of(COMMON_ERRORS.INTERNAL_ERROR, { cause: error });"
    ),
    "Error.captureStackTrace(this); Error.captureStackTrace(this, Holder);",
    "if (error instanceof Error) {} if (value instanceof globalThis.TypeError) {}",
    lines(
      "let error: Error;",
      "function fail(): TypeError | undefined { return undefined; }",
      "type Constructor = ErrorConstructor;",
      "type Kind = typeof RangeError;",
      "const cast = value as SyntaxError;",
      "interface Failure extends Error { code: string }"
    ),
    lines(
      "class FooError extends Error {",
      "  constructor(message: string) {",
      "    super(message);",
      "  }",
      "}",
      "class Bar extends TypeError {}"
    ),
    "new error(); new Errors(); new ErrorBoundary(); new FooError(); lastError();",
    'const name = "Error"; log("new Error(x)");',
    lines(
      "interface ErrorPageProps { error: Error & { digest?: string } }",
      "export default function Error({ error }: ErrorPageProps) {",
      "  return error.message;",
      "}",
      "const rendered = Error({ error: cause });",
      "const built = new Error({ error: cause });"
    ),
    lines(
      'import { TypeError } from "./components";',
      "new TypeError();",
      "class RangeError {}",
      "new RangeError();",
      "function wrap(SyntaxError: new () => object) { return new SyntaxError(); }",
      "const URIError = makeComponent();",
      "URIError();"
    ),
    lines("const globalThis = { Error: Base };", 'new globalThis.Error("x");'),
    {
      code: 'new TypeError("x"); new Error("x");',
      options: [{ runtimeErrors: ["RangeError"] }],
    },
  ],
  invalid: [
    {
      code: 'new Error("x");',
      errors: [construction("Error")],
    },
    {
      code: 'Error("x");',
      errors: [construction("Error")],
    },
    {
      code: 'new globalThis.Error("x");',
      errors: [construction("Error")],
    },
    {
      code: 'reject(new TypeError("x"));',
      errors: [construction("TypeError")],
    },
    ...RUNTIME_CLASSES.map((name) => ({
      code: lines(`throw new ${name}("x");`, `throw ${name}("x");`),
      errors: [construction(name, 1), construction(name, 2)],
    })),
    {
      code: lines(
        "function make(): Error {",
        '  return new Error("x");',
        "}",
        'const fail = () => RangeError("x");',
        'const rejected = Promise.reject(new TypeError("x"));'
      ),
      errors: [
        construction("Error", 2),
        construction("RangeError", 4),
        construction("TypeError", 5),
      ],
    },
    {
      code: lines(
        IMPORT_COMMON,
        'throw RegisteredError.of(COMMON_ERRORS.INTERNAL_ERROR, { cause: new Error("x") });',
        'throw new Error("y", { cause: error });'
      ),
      errors: [construction("Error", 2), construction("Error", 3)],
    },
    {
      code: 'new AggregateError([new Error("a"), TypeError("b")], "c");',
      errors: [construction("AggregateError"), construction("Error"), construction("TypeError")],
    },
    {
      code: lines(
        "new Error;",
        'new (Error as ErrorConstructor)("x");',
        'new (Error satisfies ErrorConstructor)("x");',
        'new Error!("x");',
        'new (<ErrorConstructor>Error)("x");',
        '(Error as ErrorConstructor)("x");'
      ),
      errors: [1, 2, 3, 4, 5, 6].map((line) => construction("Error", line)),
    },
    {
      code: lines(
        'new globalThis["TypeError"]("x");',
        "new globalThis[`RangeError`]();",
        'new (globalThis as typeof globalThis).Error("x");',
        'globalThis.URIError("x");',
        'globalThis?.EvalError("x");',
        'Error?.("x");',
        '(globalThis?.Error)("x");'
      ),
      errors: [
        construction("TypeError", 1),
        construction("RangeError", 2),
        construction("Error", 3),
        construction("URIError", 4),
        construction("EvalError", 5),
        construction("Error", 6),
        construction("Error", 7),
      ],
    },
    {
      code: lines("throw Error`x`;", "const tagged = globalThis.TypeError`y`;"),
      errors: [construction("Error", 1), construction("TypeError", 2)],
    },
    {
      code: lines(
        "interface Error { code?: string }",
        "type TypeError = string;",
        'import type { RangeError } from "./types";',
        "declare const SyntaxError: SyntaxErrorConstructor;",
        "declare function URIError(message: string): Error;",
        'new Error("x");',
        'new TypeError("x");',
        'new RangeError("x");',
        'SyntaxError("x");',
        'URIError("x");'
      ),
      errors: [
        construction("Error", 6),
        construction("TypeError", 7),
        construction("RangeError", 8),
        construction("SyntaxError", 9),
        construction("URIError", 10),
      ],
    },
    {
      code: lines(
        "class Holder extends Base {",
        "  fail() {",
        '    return new Error("x");',
        "  }",
        "}"
      ),
      errors: [construction("Error", 3)],
    },
    {
      code: 'new TypeError("x"); new FooError("x");',
      options: [{ runtimeErrors: ["TypeError", "FooError"] }],
      errors: [construction("TypeError"), construction("FooError")],
    },
  ],
});

ruleTester.run("no-runtime-error: a class chosen by an expression", rule, {
  valid: [
    "new (flag ? Foo : Bar)(); (ready ? first : second)(); new (left ?? right)();",
    "new (Error, Foo)(); (TypeError, factory)();",
    "new (flag ? FooError : Other)();",
  ],
  invalid: [
    {
      code: lines(
        'throw new (flag ? Error : TypeError)("x");',
        'throw new (C ?? Error)("x");',
        'throw new (0, Error)("x");',
        'throw new (ready && RangeError)("x");',
        'throw new (fallback || globalThis.URIError)("x");'
      ),
      errors: [
        construction("Error", 1),
        construction("Error", 2),
        construction("Error", 3),
        construction("RangeError", 4),
        construction("URIError", 5),
      ],
    },
    {
      code: lines(
        'throw new (a ? (b, Error) : (c ?? TypeError))("x");',
        'throw new ((flag ? Error : Other) as ErrorConstructor)("x");',
        'throw new (flag ? (Error as ErrorConstructor) : Other)("x");',
        'throw new (flag ? FooError : SyntaxError)("x");',
        'throw (flag ? Error : TypeError)("x");',
        "throw (flag ? Other : EvalError)`x`;",
        'throw new (flag ? globalThis?.ReferenceError : Other)("x");'
      ),
      errors: [
        construction("Error", 1),
        construction("Error", 2),
        construction("Error", 3),
        construction("SyntaxError", 4),
        construction("Error", 5),
        construction("EvalError", 6),
        construction("ReferenceError", 7),
      ],
    },
    {
      code: lines(
        'throw new (0, globalThis).Error("x");',
        'throw (0, globalThis)["TypeError"]("x");',
        'throw new (a ? globalThis : globalThis)["RangeError"]("x");',
        'throw new (flag ? globalThis : window).URIError("x");',
        'throw new (await globalThis).SyntaxError("x");',
        'throw new globalThis.globalThis.EvalError("x");'
      ),
      errors: [
        construction("Error", 1),
        construction("TypeError", 2),
        construction("RangeError", 3),
        construction("URIError", 4),
        construction("SyntaxError", 5),
        construction("EvalError", 6),
      ],
    },
    {
      code: lines(
        'throw new (await Error)("x");',
        'throw (await TypeError)("x");',
        'throw (0, Error)("x");',
        'throw new (await (flag ? Other : RangeError))("x");',
        "throw (await globalThis.URIError)`x`;"
      ),
      errors: [
        construction("Error", 1),
        construction("TypeError", 2),
        construction("Error", 3),
        construction("RangeError", 4),
        construction("URIError", 5),
      ],
    },
  ],
});

ruleTester.run("no-runtime-error: what shadows the name and what does not", rule, {
  valid: [
    lines("enum Error { A }", 'new Error("x");'),
    lines('import Error = require("./x");', 'new Error("x");'),
  ],
  invalid: [
    {
      code: lines(
        "function f<Error>() {",
        '  return new Error("x");',
        "}",
        "class Box<TypeError> {",
        "  m() {",
        '    return new TypeError("x");',
        "  }",
        "}"
      ),
      errors: [construction("Error", 2), construction("TypeError", 6)],
    },
    {
      code: lines("declare global {", "  var Error: ErrorConstructor;", "}", 'new Error("x");'),
      errors: [construction("Error", 4)],
    },
    {
      code: lines('import type Error = require("./x");', 'new Error("x");'),
      errors: [construction("Error", 2)],
    },
    {
      code: lines('import { type Error } from "./x";', 'new Error("x");'),
      errors: [construction("Error", 2)],
    },
  ],
});

ruleTester.run("no-runtime-error: a construction inside a site of the other rule", rule, {
  valid: [],
  invalid: [
    {
      code: 'reply.status(500).send(new Error("x"));',
      errors: [{ ...construction("Error"), column: 24, endColumn: 38 }],
    },
    {
      code: 'this.sendError(ctx, 500, new Error("x").message);',
      errors: [{ ...construction("Error"), column: 26, endColumn: 40 }],
    },
  ],
});

ruleTester.run("no-runtime-error: what the rule does not see", rule, {
  valid: [
    'new x.Error("x"); errors.TypeError("x"); new window.RangeError();',
    'const E = Error; new E("x"); E("x");',
    'new globalThis[name]("x"); globalThis[`${kind}Error`]("x");',
    'Reflect.construct(Error, ["x"]);',
    'Error.call(this, "x"); TypeError.apply(null, ["x"]);',
    'new (pick())("x"); new classes[0]("x"); new (E = Error)("x");',
    'new [Error][0]("x"); new ({ E: Error }).E("x"); new (Error.prototype.constructor)("x");',
    'new (Object.getPrototypeOf(TypeError))("x"); new (class extends TypeError {})();',
    'const { Error: E } = globalThis; new E("x"); function f(F = Error) { return new F("x"); }',
    'function* g() { yield new (yield Error)("x"); } const g2 = globalThis; new g2.Error("x");',
  ],
  invalid: [],
});

ruleTester.run("no-runtime-error: the other rule's sites", rule, {
  valid: [...NO_INLINE_ERROR_SITES],
  invalid: [],
});

describe("the errors plugin", () => {
  const linter = new Linter({ configType: "flat" });
  const configWith = (
    rules: Record<string, Linter.RuleEntry>,
    options: Record<string, unknown> = {}
  ): Linter.Config[] => [
    {
      files: ["**/*.ts"],
      languageOptions: { parser: tsParser },
      plugins: { errors: plugin },
      rules: { ...rules, "errors/no-runtime-error": ["error", options] },
    },
  ];
  const reported = (source: string, config: Linter.Config[]) =>
    linter
      .verify(source, config, "feature.ts")
      .map(({ ruleId, messageId }) => ({ ruleId, messageId }));

  it("reports through the plugin entry under the rule id errors/no-runtime-error", () => {
    expect(reported('throw new Error("x");', configWith({}))).toEqual([
      { ruleId: "errors/no-runtime-error", messageId: "construction" },
    ]);
  });

  it("tells the site to build the failure from the registry", () => {
    const [message] = linter.verify('throw new Error("x");', configWith({}), "feature.ts");

    expect(message?.message).toBe(
      "`Error` is a runtime error class constructed at this site: its text is written here and it " +
        "carries no registered code, so neither a log nor a front can look its failure up. Build " +
        "the failure from the central registry, `packages/shared/src/error-registry/`, with " +
        "`RegisteredError.of(<TABLE>.<CODE>, params, { cause })` (`UseCaseError.of` in the core)."
    );
  });

  it("reports each snippet of either rule under that rule alone when both rules are on", () => {
    const both = configWith({ "errors/no-inline-error": "error" });
    const rulesOf = (source: string): string[] => [
      ...new Set(reported(source, both).map(({ ruleId }) => ruleId ?? "")),
    ];

    expect(NO_RUNTIME_ERROR_SITES.map(rulesOf)).toEqual(
      NO_RUNTIME_ERROR_SITES.map(() => ["errors/no-runtime-error"])
    );
    expect(NO_INLINE_ERROR_SITES.map(rulesOf)).toEqual(
      NO_INLINE_ERROR_SITES.map(() => ["errors/no-inline-error"])
    );
  });

  it("holds both rules to one default list of the runtime's error classes", () => {
    const runtimeDefaults = plugin.rules?.["no-runtime-error"]?.meta?.defaultOptions;
    const inlineDefaults = plugin.rules?.["no-inline-error"]?.meta?.defaultOptions;
    const [runtimeOptions] = (runtimeDefaults ?? []) as [{ runtimeErrors?: unknown }?];
    const [inlineOptions] = (inlineDefaults ?? []) as [{ runtimeErrors?: unknown }?];

    expect(runtimeDefaults).toEqual([{ runtimeErrors: RUNTIME_CLASSES }]);
    expect(runtimeOptions?.runtimeErrors).toBe(inlineOptions?.runtimeErrors);
  });

  it("accepts the options the sites gate holds the rule to", () => {
    const config = configWith({}, { runtimeErrors: RUNTIME_CLASSES });

    expect(linter.verify("const value = 1;", config, "feature.ts")).toEqual([]);
  });

  it("refuses an option the rule does not declare", () => {
    expect(() =>
      linter.verify("const value = 1;", configWith({}, { bodyWriter: "a.ts" }), "feature.ts")
    ).toThrow(/should NOT have additional properties/);
  });

  it("refuses a list of runtime classes that is not a list of names", () => {
    expect(() =>
      linter.verify("const value = 1;", configWith({}, { runtimeErrors: "Error" }), "feature.ts")
    ).toThrow(/should be array/);
  });
});
