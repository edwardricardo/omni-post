/**
 * @file unusedCodeNames.test.ts
 * @description Pins `scripts/testing/unused-code/declared-names.mjs`: what the production code
 *   declares and uses by name, read over a small planted repository. One program is built for the
 *   readings that share a tree, and one for each case that breaks a declaration.
 * @layer infrastructure
 */
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  buildProgram,
  fixtureTextOf,
  plantTree,
  type TreeProgram,
} from "./unusedCodeTree.test-helpers.js";

interface NamedPlace {
  readonly name: string;
  readonly file: string;
  readonly line: number;
}
interface DeclaredNames {
  readonly tokens: NamedPlace[];
  readonly registrations: NamedPlace[];
  readonly tokenReads: NamedPlace[];
  readonly events: (NamedPlace & { type: string })[];
  readonly subscriptions: NamedPlace[];
  readonly commands: NamedPlace[];
  readonly commandHandlers: NamedPlace[];
  readonly variables: ReadonlySet<string>;
  readonly variableReads: NamedPlace[];
  readonly errors: string[];
}

const { readDeclaredNames } = (await import(
  path.join(REPO_ROOT, "scripts/testing/unused-code/declared-names.mjs")
)) as { readDeclaredNames: (program: TreeProgram) => DeclaredNames };

const BUILD_LIMIT_MS = 60_000;
const READS = "apps/api/src/reads.ts";

const readTree = (extra: Readonly<Record<string, string | null>> = {}): DeclaredNames => {
  const tree = plantTree("gate", extra);
  try {
    return readDeclaredNames(buildProgram(tree.root));
  } finally {
    tree.remove();
  }
};
const namesOf = (places: readonly NamedPlace[]): string[] => places.map(({ name }) => name);
const readsIn = (names: DeclaredNames, file: string): string[] =>
  namesOf(names.variableReads.filter((read) => read.file === file));

describe("readDeclaredNames", () => {
  let names: DeclaredNames;

  beforeAll(() => {
    names = readTree({
      [READS]: [
        'const KEY = "BY_CONSTANT";',
        'const LISTED = ["LISTED_A", "LISTED_B"] as const;',
        "const secretOf = (provider: string) => process.env[`${provider}_SECRET`];",
        "const idOf = (provider: string) => {",
        "  const key = `${provider}_ID`;",
        "  return process.env[key];",
        "};",
        "export const direct = process.env.DIRECT;",
        'export const quoted = process.env["QUOTED"];',
        "export const constant = process.env[KEY];",
        "for (const name of LISTED) void process.env[name];",
        'export const built = [secretOf("X"), secretOf("META"), idOf("X")];',
        "export const { BOUND, RENAMED: local } = process.env;",
        "export const opaque = (name: string) => process.env[name];",
        "export const whole = { ...process.env };",
        'export const indexed = process["env"].INDEXED;',
        "export const global = globalThis.process.env.GLOBAL;",
        "const pairOf = (a: string, b: string) => process.env[`${a}_${b}`];",
        'export const pair = pairOf("ONE", "TWO");',
        'const fixed = "FIXED";',
        "export const prefixed = process.env[`${fixed}_NAME`];",
        "export const unnamed = [(part: string) => process.env[`${part}_PART`]];",
        "// @ts-expect-error a call that gives nothing for the name",
        "export const missing = secretOf();",
      ].join("\n"),
      "apps/api/src/reads.test.ts": "void process.env.ONLY_IN_A_TEST;\n",
      "apps/api/vite.config.ts": "void process.env.ONLY_IN_TOOLING;\n",
      "apps/api/src/subscriptions.ts": [
        'import type { EventDispatcher } from "../../../packages/core/domain/src/events.js";',
        "declare const dispatcher: EventDispatcher | undefined;",
        "declare const registry: { register(name: string): void };",
        'dispatcher?.register("Literal", () => undefined);',
        'for (const type of ["Listed"]) dispatcher!.register(type, () => undefined);',
        'registry.register("NotAnEvent");',
        'for (const type of Object.keys({ Inline: 1, "Quoted": 2 } satisfies object)) {',
        "  dispatcher!.register(type, () => undefined);",
        "}",
      ].join("\n"),
      "apps/api/src/tokenReads.ts": [
        'import { TOKENS } from "./infrastructure/container/types.js";',
        'export const quoted = TOKENS["Mailer"];',
        "export const computed = (name: keyof typeof TOKENS) => TOKENS[name];",
      ].join("\n"),
      "packages/core/domain/src/moreEvents.ts": [
        'import { BaseDomainEvent } from "./events.js";',
        "interface Audited { readonly audited: boolean }",
        "interface Named { readonly label: string }",
        "export class PostPinned extends BaseDomainEvent implements Audited, Named {",
        '  readonly label = "pinned";',
        "  readonly audited = true;",
        '  readonly eventType = "PostPinned";',
        "}",
        'export class Plain implements Named { readonly label = "plain"; }',
      ].join("\n"),
    });
  }, BUILD_LIMIT_MS);

  it("returns no error when every catalogue is where it is declared", () => {
    expect(names.errors).toEqual([]);
  });

  it("returns the tokens, the registrations and every read that registers none", () => {
    expect(namesOf(names.tokens)).toEqual(["PostStore", "Mailer", "Clock"]);
    expect(namesOf(names.registrations)).toEqual(["PostStore", "Clock"]);
    expect(namesOf(names.tokenReads).sort()).toEqual([
      "<name>",
      "Clock",
      "Mailer",
      "PostStore",
      "PostStore",
    ]);
  });

  it("returns each event with its type and leaves the abstract base out", () => {
    expect(names.events.map(({ name, type }) => `${name}=${type}`)).toEqual([
      "PostCreated=PostCreated",
      "PostDeleted=PostDeleted",
      "PostArchived=PostArchived",
      "PostPinned=PostPinned",
    ]);
  });

  it("returns the subscriptions of a literal, of a loop and of the keys of a constant", () => {
    expect(namesOf(names.subscriptions).sort()).toEqual([
      "Inline",
      "Listed",
      "Literal",
      "PostArchived",
      "PostCreated",
      "Quoted",
    ]);
  });

  it("returns the commands and the ones a registration gives a handler to", () => {
    expect(namesOf(names.commands)).toEqual(["CREATE_POST", "DELETE_POST"]);
    expect(namesOf(names.commandHandlers)).toEqual(["CREATE_POST", "DELETE_POST"]);
  });

  it("returns the variables the four validated modules declare, a spread module's included", () => {
    expect([...names.variables].sort()).toEqual([
      "BACKEND_URL",
      "DATABASE_URL",
      "PORTAL_URL",
      "REDIS_URL",
      "SHARED_KEY",
    ]);
  });

  it("returns each variable read by name, by a constant, by a list and by a built name", () => {
    expect(readsIn(names, READS).sort()).toEqual([
      "<`${a}_${b}`>",
      "<`${fixed}_NAME`>",
      "<`${part}_PART`>",
      "<name>",
      "BOUND",
      "BY_CONSTANT",
      "DIRECT",
      "GLOBAL",
      "INDEXED",
      "LISTED_A",
      "LISTED_B",
      "META_SECRET",
      "QUOTED",
      "RENAMED",
      "X_ID",
      "X_SECRET",
    ]);
  });

  it("returns no read from a test or from a tool's configuration", () => {
    const read = namesOf(names.variableReads);
    expect(read).not.toContain("ONLY_IN_A_TEST");
    expect(read).not.toContain("ONLY_IN_TOOLING");
  });
});

describe("readDeclaredNames over a broken declaration", () => {
  const TYPES = "apps/api/src/infrastructure/container/types.ts";
  const DISPATCH = [
    'import type { EventDispatcher } from "../../../packages/core/domain/src/events.js";',
    "declare const dispatcher: EventDispatcher;",
  ];

  it.each([
    [
      "the token table is renamed",
      { [TYPES]: "export const KEYS = { Clock: 1 };\n" },
      `${TYPES} declares no object TOKENS`,
    ],
    [
      "the token table is empty",
      { [TYPES]: "export const TOKENS = {};\n" },
      `${TYPES} declares TOKENS empty`,
    ],
    [
      "a subscription names its event by a parameter",
      {
        "apps/api/src/opaque.ts": [
          ...DISPATCH,
          "export const on = (type: string) => dispatcher.register(type, () => undefined);",
        ].join("\n"),
      },
      "apps/api/src/opaque.ts:3 subscribes to type, not readable",
    ],
    [
      "a subscription loops over a list that holds a name nothing can read",
      {
        "apps/api/src/opaque.ts": [
          ...DISPATCH,
          "declare const other: string;",
          'for (const type of ["Read", other]) dispatcher.register(type, () => undefined);',
        ].join("\n"),
      },
      "apps/api/src/opaque.ts:4 subscribes to type, not readable",
    ],
    [
      "an event declares its type by a call",
      {
        "packages/core/domain/src/late.ts": [
          'import { BaseDomainEvent } from "./events.js";',
          'export class Late extends BaseDomainEvent { readonly eventType = String("Late"); }',
        ].join("\n"),
      },
      "packages/core/domain/src/late.ts:2 the event Late declares no literal eventType",
    ],
    [
      "a validated module calls no createEnv",
      { "apps/admin/lib/env.ts": "export const env = {};\n" },
      "apps/admin/lib/env.ts: no createEnv call",
    ],
  ])(
    "returns an error when %s",
    (_what, extra, problem) => {
      const names = readTree(extra);
      expect(names.errors).toContain(problem);
      expect(namesOf(names.subscriptions)).toEqual(["PostCreated", "PostArchived"]);
    },
    BUILD_LIMIT_MS
  );

  it.each([
    ["the keys of a value nothing declares", "declare const map: object;", "Object.keys(map)"],
    ["the keys of a list", 'const map = ["one"];', "Object.keys(map)"],
    [
      "the keys of an object with a computed key",
      'const map = { [String("a")]: 1, b: 2 };',
      "Object.keys(map)",
    ],
    [
      "the keys of an object with a spread",
      "const rest = {}; const map = { ...rest, b: 2 };",
      "Object.keys(map)",
    ],
    ["a variable that can change", 'let type = "One"; type = "Two";', "type"],
    ["an import that resolves to nothing", 'import { gone } from "./gone.js";', "gone"],
  ])(
    "returns an error when a subscription names its event by %s",
    (_what, declaration, value) => {
      const text = [...DISPATCH, declaration, `dispatcher.register(${value} as never, () => 1);`];
      const names = readTree({ "apps/api/src/opaque.ts": text.join("\n") });
      expect(names.errors).toEqual([
        `apps/api/src/opaque.ts:4 subscribes to ${value} as never, not readable`,
      ]);
    },
    BUILD_LIMIT_MS
  );

  it(
    "returns an error when a validated module spreads fields from a file nothing holds",
    () => {
      const { errors } = readTree({ "packages/shared/src/envFields.ts": null });
      expect(errors).toEqual([expect.stringContaining("apps/api/src/config/env.ts")]);
    },
    BUILD_LIMIT_MS
  );

  it(
    "returns no read of a token when its registration is written over several lines",
    () => {
      const text = [
        'import { TOKENS, type Container } from "./infrastructure/container/types.js";',
        "declare const container: Container;",
        "container.registerInstance(",
        "  TOKENS.Mailer,",
        "  () => undefined",
        ");",
      ];
      const types = "apps/api/src/infrastructure/container/types.ts";
      const names = readTree({
        "apps/api/src/late.ts": text.join("\n"),
        [types]: fixtureTextOf("gate", types).replace(
          "  resolve(",
          "  registerInstance(token: symbol, value: unknown): void;\n  resolve("
        ),
      });
      expect(namesOf(names.registrations)).toContain("Mailer");
      expect(namesOf(names.tokenReads)).not.toContain("Mailer");
    },
    BUILD_LIMIT_MS
  );

  const HANDLERS = [
    'import { POST_COMMANDS } from "../../../packages/shared/src/cqrs.js";',
    'import type { CommandBus, CommandHandler } from "./handlers.js";',
    "declare const bus: CommandBus;",
    "class Late implements CommandHandler { readonly commandType = POST_COMMANDS.CREATE_POST; }",
  ];
  const LATE = "apps/api/src/late.ts";

  it.each([
    ["built in the call", ["bus.registerCommandHandler(new Late());"]],
    ["asserted to be there", ["bus.registerCommandHandler(new Late()!);"]],
    ["held by a constant", ["const late = new Late();", "bus.registerCommandHandler(late);"]],
    ["visited by a loop", ["for (const late of [new Late()]) bus.registerCommandHandler(late);"]],
    [
      "returned by a function",
      [
        "function make(): CommandHandler[] { return [new Late()]; }",
        "make().forEach((late) => bus.registerCommandHandler(late));",
      ],
    ],
    [
      "returned by an arrow",
      ["const make = (): CommandHandler => new Late();", "bus.registerCommandHandler(make());"],
    ],
  ])(
    "returns the command when its handler is %s",
    (_what, lines) => {
      const names = readTree({ [LATE]: [...HANDLERS, ...lines].join("\n") });
      expect(names.errors).toEqual([]);
      expect(namesOf(names.commandHandlers.filter(({ file }) => file === LATE))).toEqual([
        "CREATE_POST",
      ]);
    },
    BUILD_LIMIT_MS
  );

  it(
    "returns no command for a handler that is built and never registered",
    () => {
      const names = readTree({ [LATE]: [...HANDLERS, "void new Late();"].join("\n") });
      expect(names.commandHandlers.filter(({ file }) => file === LATE)).toEqual([]);
    },
    BUILD_LIMIT_MS
  );

  it.each([
    ["a value nothing builds", "declare const late: CommandHandler;", "late"],
    [
      "a list that holds one nothing builds",
      "declare const other: CommandHandler;",
      "[new Late(), other]",
    ],
    [
      "an instance of what is no class",
      "declare const Odd: new () => CommandHandler;",
      "new Odd()",
    ],
    ["what an undeclared function returns", "void 0;", "missing()"],
    [
      "a class whose command is no key of the table",
      'class Odd { readonly commandType = "x"; }',
      "new Odd()",
    ],
    ["what a function with no body returns", "declare function make(): CommandHandler;", "make()"],
    ["an empty list's function", "function none(): never[] { return []; }", "none()"],
    ["the parameter of a function nobody gives a list to", "void 0;", "PARAMETER"],
  ])(
    "returns an error when a registration is given %s",
    (_what, declaration, value) => {
      const call =
        value === "PARAMETER"
          ? "export const on = (late: CommandHandler) => bus.registerCommandHandler(late);"
          : `bus.registerCommandHandler(${value});`;
      const names = readTree({ [LATE]: [...HANDLERS, declaration, call].join("\n") });
      const shown = value === "PARAMETER" ? "late" : value;
      expect(names.errors).toEqual([`${LATE}:6 registers ${shown}, whose command is not readable`]);
    },
    BUILD_LIMIT_MS
  );

  it(
    "returns an error when the token table spreads another",
    () => {
      const text = "const base = { One: 1 };\nexport const TOKENS = { ...base, Two: 2 };\n";
      expect(readTree({ [TYPES]: text }).errors).toContain(
        `${TYPES}:2 TOKENS is not a list of keys`
      );
    },
    BUILD_LIMIT_MS
  );

  it(
    "returns an error when a validated module is not in the tree",
    () => {
      expect(readTree({ "apps/admin/lib/env.ts": null }).errors).toEqual([
        "apps/admin/lib/env.ts is not in the program",
      ]);
    },
    BUILD_LIMIT_MS
  );
});
