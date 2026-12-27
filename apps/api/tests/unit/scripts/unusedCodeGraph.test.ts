/**
 * @file unusedCodeGraph.test.ts
 * @description Pins `scripts/testing/unused-code/program.mjs` and `symbol-graph.mjs`: which files a
 *   program holds and how their imports resolve, which declarations become nodes and with which
 *   flags, and which references become edges.
 *
 *   One planted repository serves the whole suite. Each row of a table below names a declaration or
 *   a pair of declarations and everything the graph must hold for it, so a rule that stops working
 *   and a rule that reaches too far both change a row. What a reached declaration is, is the sweep's
 *   part and is not read here.
 *
 *   A declaration is written `<file name>#<name>`, with its container before a dot, and a module by
 *   its file name alone. A name that is not unique fails the row instead of picking one.
 * @layer infrastructure
 */
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildProgram,
  buildSymbolGraph,
  plantTree,
  type GraphNode as Node,
  type PlantedTree,
  type SymbolGraph as Graph,
  type TreeProgram as Program,
} from "./unusedCodeTree.test-helpers.js";

type EdgeRow = readonly [source: string, target: string, edges: readonly string[], rule: string];
type NodeRow = readonly [
  declaration: string,
  kind: string,
  line: number,
  lines: number,
  flags: readonly string[],
  rule: string,
];

const TIMEOUT_MS = 60_000;

/** One property more than the widest type whose properties are compared. */
const WIDE_KEYS = Array.from({ length: 81 }, (_, index) => `field${index}`);
const wideType = (value: string, position: number): string =>
  WIDE_KEYS.map((key, index) => `${key}: ${index === position ? value : "number"}`).join("; ");

/**
 * What the fixture cannot hold as files: build output and generated code, which git ignores, and the
 * packages and configuration only the resolution cases need.
 */
const RESOLUTION_FILES: Readonly<Record<string, string>> = {
  "packages/kit/package.json": '{ "name": "@planted/kit" }',
  "packages/kit/src/index.ts":
    "export const kitRoot = 1;\nexport interface KitContext { kitName: string }\n",
  "packages/kit/src/tools/hammer.ts": "export const hammer = 1;\n",
  "packages/kit/extra.ts": "export const kitExtra = 1;\n",
  "packages/group/nested/package.json": '{ "name": "@planted/nested" }',
  "packages/group/nested/src/index.ts": "export const nestedRoot = 1;\n",
  "packages/built/src/index.ts": "export const builtRoot = 1;\n",
  "packages/built/src/folder/index.ts": "export const builtFolder = 1;\n",
  "packages/built/dist/index.d.ts": "export declare const builtRoot: number;\n",
  "packages/built/dist/folder.d.ts": "export declare const builtFolder: number;\n",
  "apps/api/src/resolution/importer.ts": [
    'import { kitRoot } from "@planted/kit";',
    'import { hammer } from "@planted/kit/tools/hammer";',
    'import { kitExtra } from "@planted/kit/extra";',
    'import { nestedRoot } from "@planted/nested";',
    'import { builtRoot } from "../../../../packages/built/dist/index.js";',
    'import { builtFolder } from "../../../../packages/built/dist/folder.js";',
    'import { absent } from "@planted/absent";',
    "export const imported = [kitRoot, hammer, kitExtra, nestedRoot, builtRoot, builtFolder, absent];",
    "",
  ].join("\n"),
  "apps/api/src/resolution/absent-again.ts": 'export { absent } from "@planted/absent";\n',
  "apps/api/src/resolution/ambient-port.ts": "export interface AmbientPort { hoisted(): void }\n",
  "apps/api/src/resolution/kit-augmentation.d.ts": [
    "export {};",
    'declare module "@planted/kit" {',
    '  import type { AmbientPort } from "./ambient-port.js";',
    "  interface KitContext { port: AmbientPort }",
    "}",
    "",
  ].join("\n"),
  "apps/api/src/resolution/ambient-reader.ts": [
    'import type { KitContext } from "@planted/kit";',
    "export const readsAmbient = (context: KitContext): void => context.port.hoisted();",
    "",
  ].join("\n"),
  "apps/api/src/resolution/wide.ts": [
    'import type { SlotPort } from "../shapes/structural.js";',
    "export class InWideSlot { slot(): void {} }",
    `declare const wide: { ${wideType("InWideSlot", 0)} };`,
    `declare function takesWide(slots: { ${wideType("SlotPort", 0)} }): void;`,
    "export const passesWide = (): void => takesWide(wide);",
    "export class InWideTable { slot(): void {} }",
    `declare const table: { ${wideType("InWideTable", WIDE_KEYS.length - 1)} };`,
    "declare function takesTable(slots: { [name: string]: SlotPort | number }): void;",
    "export const passesTable = (): void => takesTable(table);",
    "",
  ].join("\n"),
  "apps/client/tsconfig.json": JSON.stringify({
    compilerOptions: {
      module: "ESNext",
      moduleResolution: "bundler",
      paths: { "#own/*": ["./own/*"] },
    },
  }),
  "apps/client/own/by-config.ts": "export const byConfig = 1;\n",
  "apps/client/lib/by-alias.ts": "export const byAlias = 1;\n",
  "apps/client/lib/importer.ts": [
    'import { byAlias } from "@/lib/by-alias";',
    'import { byConfig } from "#own/by-config";',
    "export const portalImports = [byAlias, byConfig];",
    "",
  ].join("\n"),
  "apps/api/src/.hidden/ignored.ts": "export const hiddenFolder = 1;\n",
  "apps/api/src/.ignored.ts": "export const hiddenFile = 1;\n",
  "apps/api/dist/ignored.ts": "export const buildOutput = 1;\n",
  "infra/prisma/generated/client.ts":
    "export interface GeneratedPort { generatedMember(): void }\n",
  "infra/prisma/src/index.ts": [
    'import type { GeneratedPort } from "../generated/client.js";',
    "export class ImplementsGenerated implements GeneratedPort { generatedMember(): void {} }",
    "export const KEYED_GENERATED: GeneratedPort = { generatedMember: () => undefined };",
    "",
  ].join("\n"),
  "docs/ignored.ts": "export const outsideSource = 1;\n",
};

const NODES: readonly NodeRow[] = [
  ["node-shapes.ts", "module", 1, 0, [], "a module starts at line 1 and owns no line"],
  ["node-shapes.ts#default", "function", 2, 1, [], "a default function with no name"],
  ["default-object.ts#default", "const", 2, 1, ["default-export"], "a default object literal"],
  ["default-object.ts#default.defaultKey", "key", 2, 1, [], "a key of a default object literal"],
  ["node-shapes.ts#leftPart", "const", 4, 1, ["destructured"], "a destructured name"],
  ["node-shapes.ts#deepPart", "const", 4, 1, ["destructured"], "a nested destructured name"],
  ["node-shapes.ts#restParts", "const", 4, 1, ["destructured"], "a destructured rest"],
  ["node-shapes.ts#thirdItem", "const", 5, 1, ["destructured"], "a hole in an array pattern"],
  ["node-shapes.ts#FROZEN", "const", 6, 1, ["init-calls"], "an initializer that calls"],
  [
    "node-shapes.ts#FROZEN.frozenKey",
    "key",
    6,
    1,
    [],
    "a key read through Object.freeze and as const",
  ],
  [
    "node-shapes.ts#SPREAD_KEYS",
    "const",
    7,
    1,
    ["spread"],
    "a keyed constant that spreads another",
  ],
  ["node-shapes.ts#SPREAD_KEYS.quoted-key", "key", 7, 1, [], "a quoted key"],
  ["cases.ts#SAT.satA", "key", 25, 1, [], "a key read through satisfies"],
  ["node-shapes.ts#ClassValue", "class", 8, 3, [], "a class expression"],
  [
    "node-shapes.ts#ClassValue.classValueMethod",
    "method",
    9,
    1,
    [],
    "a method of a class expression",
  ],
  ["node-shapes.ts#lazyValue", "const", 11, 1, [], "a call inside a function body runs later"],
  ["node-shapes.ts#awaited", "const", 12, 1, ["init-calls"], "a call inside a template"],
  ["node-shapes.ts#localOnly", "function", 13, 3, [], "a function no export names"],
  ["node-shapes.ts#Colour", "enum", 19, 4, [], "an enum"],
  ["node-shapes.ts#Colour.Blue", "enum-member", 21, 1, [], "an enum member"],
  ["node-shapes.ts#Grouped", "namespace", 24, 3, [], "a namespace"],
  [
    "node-shapes.ts#Merged",
    "interface",
    28,
    4,
    ["merged-const"],
    "a constant merged into its interface",
  ],
  ["node-shapes.ts#Merged.mergedKey", "key", 31, 1, [], "a key of the merged constant"],
  ["node-shapes.ts#Members.#hidden", "method", 34, 1, ["private"], "a private name"],
  ["node-shapes.ts#Members.closed", "method", 35, 1, ["private"], "a private modifier"],
  ["node-shapes.ts#Members.guarded", "method", 36, 1, ["protected"], "a protected member"],
  ["node-shapes.ts#Members.unwritten", "method", 37, 1, ["abstract"], "an abstract member"],
  ["node-shapes.ts#Members.arrowMember", "method", 41, 3, [], "a property that holds a function"],
  ["node-shapes.ts#Members.[Symbol.iterator]", "method", 44, 1, ["computed"], "a computed name"],
  ["cases.ts#GS.total", "method", 8, 2, [], "a getter and its setter are one node"],
  ["cases.ts#ov", "function", 16, 3, [], "the overloads of a function are one node"],
  ["node-shapes.ts#PortShapes.signature", "port-method", 48, 1, [], "a method signature"],
  ["node-shapes.ts#PortShapes.property", "port-method", 49, 1, [], "a function-typed property"],
  [
    "node-shapes.ts#PortShapes.optional",
    "port-method",
    50,
    1,
    [],
    "an optional function-typed property",
  ],
  [
    "node-shapes.ts#AliasShapes.inUnion",
    "port-method",
    53,
    1,
    [],
    "a literal inside an alias's union",
  ],
  [
    "node-shapes.ts#AliasShapes.inIntersection",
    "port-method",
    53,
    1,
    [],
    "a literal inside an alias's intersection",
  ],
  [
    "node-shapes.ts#takesNested.deepAnon",
    "port-method",
    55,
    1,
    ["anon"],
    "a member of a nested type literal",
  ],
  [
    "types-and-keys.ts#DynHost.hook",
    "port-method",
    7,
    1,
    ["anon"],
    "a member of a constructor's type literal",
  ],
  ["casts-and-loads.ts#plantedBrand", "const", 45, 1, ["ambient"], "a declare statement"],
  ["globalaug.ts#global", "namespace", 4, 3, ["ambient", "augmentation"], "a global augmentation"],
  [
    "ambient.d.ts#global",
    "namespace",
    4,
    5,
    ["ambient", "augmentation"],
    "an augmentation of a declaration file",
  ],
  [
    "heritage.ts#./augtarget.js",
    "namespace",
    21,
    3,
    ["ambient", "augmentation"],
    "a module augmentation",
  ],
  [
    "structural.ts#LibraryListener.handleEvent",
    "method",
    124,
    1,
    ["extern-impl"],
    "a member a library's type names",
  ],
  ["structural.ts#LibraryListener.ownListener", "method", 125, 1, [], "a member no library names"],
  [
    "heritage.ts#PLANTED_LIB_OPTS.requestTimeout",
    "key",
    19,
    1,
    ["extern-impl"],
    "a key a library's type names",
  ],
  [
    "structural.ts#LibraryChild",
    "class",
    127,
    1,
    ["extern-base"],
    "a class that extends a library's",
  ],
  [
    "test-loaded.ts#loadedUnused",
    "function",
    4,
    1,
    ["test-named"],
    "a file named as a test that production loads",
  ],
  [
    "tool-loaded.ts#toolUnused",
    "function",
    3,
    1,
    ["tooling-named"],
    "a tooling file that production loads",
  ],
  ["node-shapes.ts#builtValue", "const", 57, 1, ["init-calls"], "an initializer that constructs"],
  ["node-shapes.ts#taggedValue", "const", 58, 1, ["init-calls"], "an initializer that calls a tag"],
  ["node-shapes.ts#awaitedValue", "const", 59, 1, ["init-calls"], "an initializer that awaits"],
  ["node-shapes.ts#ANGLED.angledKey", "key", 60, 1, [], "a key read through an angle assertion"],
  [
    "node-shapes.ts#ASSERTED.assertedKey",
    "key",
    61,
    1,
    [],
    "a key read through a non-null assertion",
  ],
  [
    "node-shapes.ts#MixedCallable.mixedMember",
    "port-method",
    63,
    1,
    [],
    "a union that holds a function",
  ],
  [
    "node-shapes.ts#takesIterable.[Symbol.iterator]",
    "port-method",
    66,
    1,
    ["anon", "computed"],
    "a computed name in a type literal",
  ],
  [
    "edge-shapes.ts#DECLARED_ELSEWHERE.declaredMember",
    "key",
    168,
    1,
    ["extern-impl"],
    "a key a declaration file's type names",
  ],
  [
    "structural.ts#InRest.concat",
    "method",
    37,
    1,
    ["extern-impl"],
    "an argument read against the rest parameter's own type",
  ],
  [
    "index.ts#ImplementsGenerated.generatedMember",
    "method",
    2,
    1,
    ["extern-impl"],
    "a member the generated client's type names",
  ],
  [
    "index.ts#KEYED_GENERATED.generatedMember",
    "key",
    3,
    1,
    [],
    "a key the generated client's type names",
  ],
];

const EDGES: readonly EdgeRow[] = [
  ["edge-shapes.ts", "side-effect.ts", ["import x1"], "an import for its effect"],
  ["edge-shapes.ts", "mixed.ts", ["import x1"], "an import that names a value and a type"],
  ["edge-shapes.ts", "namespace-members.ts", ["import x1"], "a namespace import"],
  ["edge-shapes.ts", "default-target.ts", ["import x1"], "a default import"],
  ["edge-shapes.ts", "star-target.ts", ["import x1"], "an export star"],
  ["edge-shapes.ts", "only-type.ts", [], "a type-only import loads nothing"],
  ["edge-shapes.ts", "inline-type.ts", [], "an import whose every name is a type loads nothing"],
  ["edge-shapes.ts", "type-reexport.ts", [], "a type-only re-export loads nothing"],
  ["edge-shapes.ts", "type-reexport.ts#TypeReexport", [], "a type-only re-export hands nothing on"],
  ["edge-shapes.ts", "reexported.ts#reexportedValue", ["reexport x1"], "a re-export by name"],
  ["edge-shapes.ts", "reexported.ts#ReexportedType", [], "a name re-exported as a type"],
  ["node-shapes.ts", "node-shapes.ts#exportedByList", ["reexport x1"], "an export list"],
  ["default-target.ts", "default-target.ts#target", [], "a default export of a name uses nothing"],
  ["lazy-target.ts", "lazy-target.ts#lazyNamed", [], "a module does not reach what it declares"],

  ["edge-shapes.ts#usesDefault", "default-target.ts#target", ["value x1"], "a call"],
  [
    "edge-shapes.ts#repeats",
    "edge-shapes.ts#localTarget",
    ["value x2"],
    "two calls from one place",
  ],
  [
    "edge-shapes.ts#readsKey",
    "edge-shapes.ts#TABLE.rowOne",
    ["value receives#1 x1"],
    "an argument carries its call",
  ],
  ["edge-shapes.ts#UsesTypes", "mixed.ts#MixedType", ["type x1"], "a type reference"],
  ["edge-shapes.ts#ShapeChild", "edge-shapes.ts#ShapeBase", ["value x1"], "a class that extends"],
  ["edge-shapes.ts#ShapeChild", "edge-shapes.ts#ShapePort", ["type x1"], "a class that implements"],
  [
    "edge-shapes.ts#NarrowPort",
    "edge-shapes.ts#ShapePort",
    ["type x1"],
    "an interface that extends",
  ],
  [
    "edge-shapes.ts#namesMember",
    "edge-shapes.ts#ShapePort.implemented",
    ["type x1"],
    "an indexed access type",
  ],
  [
    "edge-shapes.ts#readsUnfilled",
    "edge-shapes.ts#UnfilledData",
    ["type x2"],
    "a data member no key fills is a type use",
  ],
  [
    "types-and-keys.ts#readsOpts",
    "types-and-keys.ts#ownsOpts",
    ["type x2"],
    "a data member read through a derived type",
  ],
  [
    "casts-and-loads.ts#PlantedBrandedId",
    "casts-and-loads.ts#plantedBrand",
    ["type x1"],
    "the computed name of a type's member",
  ],
  ["edge-shapes.ts#shorthand", "edge-shapes.ts#localTarget", ["value x1"], "a shorthand property"],
  [
    "edge-shapes.ts#readsBinding",
    "edge-shapes.ts#BoundSource.bound",
    ["value x1"],
    "a destructured parameter",
  ],
  [
    "edge-shapes.ts#readsBinding",
    "edge-shapes.ts#BoundSource.renamed",
    ["value x1"],
    "a renamed destructured name",
  ],
  [
    "edge-shapes.ts#assignsNamed",
    "edge-shapes.ts#BoundSource.renamed",
    ["value x1"],
    "a destructuring assignment",
  ],
  ["page.tsx#ShapesPage", "page.tsx#PanelProps.onOpen", ["value x1"], "a JSX attribute"],
  [
    "entry.ts#runLiteralReads",
    "cases.ts#PlantedDirect.viaString",
    ["value x1"],
    "a string literal key",
  ],
  ["entry.ts#runWiring", "cases.ts#CK.[KEY]", ["value x1"], "a key that is a literal constant"],
  [
    "entry.ts#runWiring",
    "cases.ts#CK",
    ["value x1"],
    "a literal constant key never indexes the class",
  ],
  ["entry.ts#runWiring", "cases.ts#UB.go", ["value x1"], "a call on a union reaches each member"],

  [
    "edge-shapes.ts#readsWhole",
    "edge-shapes.ts#TABLE",
    ["whole receives#0 x1"],
    "a keyed constant passed on",
  ],
  [
    "edge-shapes.ts#readsWhole",
    "edge-shapes.ts#Flavour",
    ["whole receives#1 x1"],
    "an enum passed on",
  ],
  [
    "edge-shapes.ts#readsMember",
    "edge-shapes.ts#Flavour",
    ["type x1", "value x1"],
    "a member read names its container",
  ],
  ["edge-shapes.ts#readsMember", "edge-shapes.ts#Flavour.Sweet", ["value x1"], "an enum member"],
  [
    "edge-shapes.ts#readsComputed",
    "edge-shapes.ts#TABLE",
    ["dyn x1", "whole x1"],
    "a key of any string",
  ],
  [
    "edge-shapes.ts#readsDynamic",
    "edge-shapes.ts#TABLE.rowTwo",
    ["value x1"],
    "a key whose type names two keys",
  ],
  [
    "edge-shapes.ts#readsNine",
    "edge-shapes.ts#NINE",
    ["dyn x1", "type x1", "whole x1"],
    "a key whose type names more than eight keys",
  ],
  ["edge-shapes.ts#readsNine", "edge-shapes.ts#NINE.k1", [], "more than eight names name no key"],
  [
    "edge-shapes.ts#readsNumeric",
    "edge-shapes.ts#NUMBERED",
    ["value x1", "whole x1"],
    "a number is no computed key",
  ],
  [
    "heritage.ts#runHeritage",
    "heritage.ts#PLANTED_REC",
    ["whole x1"],
    "names that resolve to the library fall back to the container",
  ],
  [
    "types-and-keys.ts#DynHost.call",
    "types-and-keys.ts#DynHost.beta",
    ["value x1"],
    "a computed read of this",
  ],
  [
    "types-and-keys.ts#DynHost.call",
    "types-and-keys.ts#DynHost.hook",
    [],
    "a computed read never reaches a type literal inside",
  ],
  [
    "types-and-keys.ts#pickHandler",
    "types-and-keys.ts#pickHandler.left",
    ["value x1"],
    "a computed read of a type literal",
  ],
  [
    "types-and-keys.ts#pickHandler",
    "types-and-keys.ts#pickHandler.unusedOther",
    [],
    "a computed read leaves its neighbour literal",
  ],

  [
    "edge-shapes.ts#readsNamespace",
    "namespace-members.ts#readMember",
    ["value x1"],
    "a member of a namespace",
  ],
  [
    "edge-shapes.ts#readsNamespace",
    "namespace-members.ts#MEMBER_TABLE",
    [],
    "a namespace read by member reaches nothing else",
  ],
  [
    "edge-shapes.ts#passesNamespace",
    "namespace-members.ts#readMember",
    ["value ns-whole x1"],
    "a namespace passed on",
  ],
  [
    "edge-shapes.ts#passesNamespace",
    "namespace-members.ts#MEMBER_TABLE",
    ["whole ns-whole x1"],
    "a keyed export of a namespace passed on",
  ],
  [
    "edge-shapes.ts#passesNamespace",
    "namespace-members.ts#MemberType",
    ["type ns-whole x1"],
    "a type of a namespace passed on",
  ],
  [
    "entry.ts#runWiring",
    "computed-source.ts#dynTwo",
    ["value x1"],
    "a namespace read by a union of names",
  ],
  ["entry.ts#runWiring", "star-source.ts#reA", ["value x1"], "a name read through an export star"],
  [
    "entry.ts#runWiring",
    "namespace-source.ts#nsCUsed",
    ["value x1"],
    "a name read through an export star as a namespace",
  ],

  [
    "casts-and-loads.ts#lazyEscape",
    "lazy-target.ts",
    ["import x1"],
    "an import() loads its module",
  ],
  [
    "casts-and-loads.ts#lazyEscape",
    "lazy-target.ts#lazyNamed",
    ["value import() x1"],
    "an import() returned",
  ],
  [
    "casts-and-loads.ts#lazyEscape",
    "lazy-target.ts#LAZY_KEYS",
    ["whole import() x1"],
    "a keyed export of an import() returned",
  ],
  [
    "casts-and-loads.ts#lazyArrow",
    "lazy-arrow.ts#arrowDefault",
    ["value import() x1"],
    "an import() an arrow returns",
  ],
  [
    "casts-and-loads.ts#lazyPicked",
    "lazy-picked.ts#pickedExport",
    ["value x1"],
    "an import() destructured",
  ],
  [
    "casts-and-loads.ts#lazyPicked",
    "lazy-picked.ts#notPicked",
    [],
    "an import() destructured reaches nothing else",
  ],
  ["loads.ts#loadsByName", "held.ts#heldRead", ["value x1"], "an import() held and read by member"],
  [
    "loads.ts#loadsByName",
    "held.ts#heldUnread",
    [],
    "an import() held reaches nothing it does not read",
  ],
  [
    "loads.ts#loadsByName",
    "passed.ts#passedExport",
    ["value import() x1"],
    "an import() held and passed on",
  ],
  [
    "loads.ts#loadsByName",
    "passed.ts#PassedType",
    ["type import() x1"],
    "a type of an import() passed on",
  ],

  [
    "edge-shapes.ts#ShapePort.implemented",
    "edge-shapes.ts#ShapeChild.implemented",
    ["impl heritage x1"],
    "a member a class implements",
  ],
  [
    "edge-shapes.ts#ShapeBase.overridden",
    "edge-shapes.ts#ShapeChild.overridden",
    ["impl heritage x1"],
    "a member a class overrides",
  ],
  [
    "edge-shapes.ts#ShapePort.implemented",
    "edge-shapes.ts#NarrowPort.implemented",
    ["impl heritage x1"],
    "a member an interface narrows",
  ],
  [
    "types-and-keys.ts#Port2.save2",
    "types-and-keys.ts#BaseRepoP.save2",
    ["impl heritage x1"],
    "a member a class implements by inheritance",
  ],
  [
    "cases.ts#SatPort.satA",
    "cases.ts#SAT.satA",
    ["impl objlit x1"],
    "a key that implements a port's member",
  ],
  [
    "edge-shapes.ts#providesInline",
    "edge-shapes.ts#ShapeOptions.onDone",
    ["provide x1"],
    "an inline object that supplies a port's member",
  ],
  [
    "edge-shapes.ts#readsDeclared",
    "edge-shapes.ts#FILLED.retries",
    ["fills x1"],
    "a declared member a key fills",
  ],
  [
    "types-and-keys.ts#runTypesAndKeys",
    "planted.test.ts#testConfig.limit",
    ["fills x1"],
    "a declared member a test's key fills",
  ],
  ["edge-shapes.ts", "default-beside-type.ts", ["import x1"], "a default import beside a type"],
  ["edge-shapes.ts", "empty-list.ts", ["import x1"], "an import that names nothing"],
  [
    "edge-shapes.ts",
    "inline-reexport.ts",
    [],
    "a re-export whose every name is a type loads nothing",
  ],
  ["node-shapes.ts", "node-shapes.ts#Grouped", [], "an import alias uses nothing"],
  [
    "edge-shapes.ts#readsNamespaceKey",
    "namespace-members.ts#MEMBER_TABLE",
    ["value x1"],
    "a key read through a namespace",
  ],
  [
    "edge-shapes.ts#passesNamespace",
    "reexported.ts#reexportedValue",
    [],
    "a name a whole namespace only re-exports is left out",
  ],
  ["edge-shapes.ts#recurses", "edge-shapes.ts#recurses", [], "recursion is no caller"],
  [
    "edge-shapes.ts#usesMerged",
    "edge-shapes.ts#MergedPair",
    ["type x1"],
    "a constant merged into an interface is reached as a type",
  ],
  [
    "edge-shapes.ts#readsPosition",
    "edge-shapes.ts#POSITIONS",
    ["whole x1"],
    "a number indexes no member",
  ],
  [
    "edge-shapes.ts#readsLiteral",
    "edge-shapes.ts#holdsLiteral.secondHeld",
    ["value dyn x1"],
    "a type literal indexed with any string",
  ],
  [
    "edge-shapes.ts#readsLiteral",
    "edge-shapes.ts#holdsLiteral",
    ["type x1"],
    "an indexed type literal never reaches its holder",
  ],
  [
    "edge-shapes.ts#Branded",
    "edge-shapes.ts#shapeBrand",
    ["type x1"],
    "the computed name of an interface's member",
  ],
  [
    "edge-shapes.ts#ImplementsClass",
    "edge-shapes.ts#ShapeBase",
    ["type x1"],
    "a class that implements a class",
  ],
  [
    "edge-shapes.ts#StaticBase.made",
    "edge-shapes.ts#StaticChild.made",
    ["impl heritage x1"],
    "a static member a class overrides",
  ],
  [
    "edge-shapes.ts#HiddenPort.hiddenStep",
    "edge-shapes.ts#PrivateOwn.hiddenStep",
    [],
    "a private member fills no port",
  ],
  [
    "edge-shapes.ts#HiddenPort.hiddenStep",
    "edge-shapes.ts#PrivateBase.hiddenStep",
    [],
    "an inherited private member fills no port",
  ],
  [
    "edge-shapes.ts#suppliesClass",
    "edge-shapes.ts#BoundSource.bound",
    [],
    "an inline object supplies a port's member only",
  ],
  [
    "loads.ts#loadsByName",
    "star-target.ts#starValue",
    ["value import() x1"],
    "a name an escaping import() re-exports",
  ],
  [
    "edge-shapes.ts#readsRenamed",
    "edge-shapes.ts#BoundSource.renamed",
    ["value x1"],
    "a renamed name read",
  ],
  [
    "edge-shapes.ts#readsRenamed",
    "edge-shapes.ts#BoundSource.bound",
    [],
    "the new name of a renamed one reads nothing",
  ],
  ["self-import.ts", "self-import.ts", [], "a module that imports itself is no loader"],
  ["edge-shapes.ts", "mixed.ts#mixedValue", ["reexport x1"], "an imported name handed on"],
  [
    "loads.ts#loadsInPlace",
    "member-read.ts#readInPlace",
    ["value x1"],
    "an import() read by member",
  ],
  [
    "loads.ts#loadsInPlace",
    "member-read.ts#unreadInPlace",
    [],
    "an import() read by member reaches nothing else",
  ],
  [
    "self-import.ts",
    "self-import.ts#readsSelf",
    [],
    "a module that passes itself on at its top level",
  ],
];

/** Each class of `structural.ts` with the one way its instance flows into the port's slot. */
const FLOWS: readonly (readonly [holder: string, edges: readonly string[], way: string])[] = [
  ["InArgument", ["impl struct x1"], "is an argument"],
  ["InVariable", ["impl struct x1"], "initializes a typed variable"],
  ["InReturn", ["impl struct x1"], "is returned"],
  ["InArrow", ["impl struct x1"], "is an arrow's body"],
  ["InArray", ["impl struct x1"], "is an array's element"],
  ["InPromise", ["impl struct x1"], "is a generic's argument"],
  ["InProperty", ["impl struct x1"], "is a property of what is passed"],
  ["InFactory", ["impl struct x1"], "is what a passed function returns"],
  ["InGeneric", ["impl struct x1"], "meets a type parameter's constraint"],
  ["InSpread", ["impl struct x1"], "is spread into a typed object"],
  ["InShorthand", ["impl struct x1"], "is a shorthand property"],
  ["InAngle", ["impl struct x1"], "goes through angle assertions"],
  ["InSatisfies", ["impl struct x1"], "is checked with satisfies"],
  ["InConditional", ["impl struct x1"], "is a branch of a conditional"],
  ["InAssignment", ["impl struct x1"], "is assigned"],
  ["InUnionSlot", ["impl struct x1"], "meets one member of a union"],
  ["InInstance", ["impl struct x1"], "is registered under a token resolved as the port"],
  ["InEitherTwo", ["impl struct x1"], "is one of a union passed on"],
  ["InInnerGeneric", ["impl struct x1"], "meets a constraint inside an object"],
  ["InIndexed", ["impl struct x1"], "is what an index signature holds"],
  ["InIndexProperty", ["impl struct x1"], "is a property that fills an index signature"],
  ["InAliasArgument", ["impl struct x1"], "is the argument of a generic alias"],
  ["InRest", ["impl struct x1"], "is a rest argument"],
  ["InSink", ["impl struct x1"], "is the argument of a constraint's generic"],
  ["InTokenTable", ["impl struct x1"], "is built under a token of a table, read with tryResolve"],
  ["InSharedToken", ["impl struct x1"], "is built under a token another file resolves"],
  ["AtDepthLimit", ["impl struct x1"], "sits four levels inside"],
  ["PastDepthLimit", [], "sits five levels inside"],
  ["InInference", [], "initializes an untyped variable"],
  ["NowhereUsed", [], "meets no slot"],
];

describe("unused-code graph", () => {
  let planted: PlantedTree;
  let program: Program;
  let graph: Graph;

  const describeNode = ({ file, name, kind, container }: Node): string => {
    const owner = container === null ? "" : `${graph.nodes[container]?.name}.`;
    return kind === "module"
      ? path.posix.basename(file)
      : `${path.posix.basename(file)}#${owner}${name}`;
  };

  const nodeAt = (declaration: string): Node => {
    const [node, ...others] = graph.nodes.filter((each) => describeNode(each) === declaration);
    if (!node || others.length) {
      throw new Error(`${declaration}: ${node ? others.length + 1 : 0} nodes of that name`);
    }
    return node;
  };

  const edgesBetween = (source: string, target: string): string[] => {
    const [src, dst] = [nodeAt(source).id, nodeAt(target).id];
    return graph.edges
      .filter((edge) => edge.src === src && edge.dst === dst)
      .map(({ kind, ctx, count }) => [kind, ctx, `x${count}`].filter(Boolean).join(" "))
      .sort();
  };

  beforeAll(() => {
    planted = plantTree("graph", RESOLUTION_FILES);
    program = buildProgram(planted.root);
    graph = buildSymbolGraph(program);
  }, TIMEOUT_MS);

  afterAll(() => planted.remove());

  describe("the program", () => {
    it("returns no error when every file and configuration was read", () => {
      expect(program.errors).toEqual([]);
    });

    it.each([
      ["apps/api/src/.hidden/ignored.ts", "a dot-folder"],
      ["apps/api/src/.ignored.ts", "a dot-file"],
      ["apps/api/dist/ignored.ts", "build output"],
      ["infra/prisma/generated/client.ts", "generated code"],
      ["docs/ignored.ts", "a folder that holds no source"],
    ])("never lists %s nor counts it as the repository's given %s", (file) => {
      const listed = program.program.getRootFileNames();
      const owned = program.repoFiles.map(({ fileName }) => fileName);

      expect([...listed, ...owned].map(program.relative)).not.toContain(file);
    });

    it.each([
      ["apps/api/src/routes/a.ts", "prod"],
      ["packages/core/posts/src/a.ts", "prod"],
      ["infra/prisma/src/a.ts", "infra"],
      ["apps/admin/lib/a.ts", "next"],
      ["apps/client/app/page.tsx", "next"],
      ["apps/api/scripts/a.ts", "tooling"],
      ["infra/prisma/a.ts", "tooling"],
      ["apps/api/src/a.d.ts", "decl"],
      ["infra/prisma/generated/a.ts", "generated"],
      ["../elsewhere/a.ts", "external"],
      ["node_modules/a/index.d.ts", "external"],
      ["apps/client/.next/types/a.ts", "external"],
      ["apps/api/src/a.test.ts", "test"],
      ["apps/api/src/a.spec.tsx", "test"],
      ["apps/api/src/a.bench.ts", "test"],
      ["packages/ui/src/a.stories.tsx", "test"],
      ["packages/ui/src/__mocks__/a.ts", "test"],
      ["apps/client/e2e/a.ts", "test"],
      ["apps/api/src/testing/a.ts", "test"],
      ["apps/api/src/test-doubles.ts", "test"],
      ["packages/ui/vitest.config.ts", "test"],
      ["packages/vitest-shared/src/a.ts", "test"],
      ["packages/test-contracts/src/a.ts", "test"],
      ["apps/api/src/contest/a.ts", "prod"],
    ])("returns the category of %s as %s", (file, category) => {
      expect(program.categoryOf(file)).toBe(category);
    });

    it.each([
      ["importer.ts#imported", "index.ts#kitRoot", "a workspace package's name"],
      ["importer.ts#imported", "hammer.ts#hammer", "a path inside a workspace package's source"],
      ["importer.ts#imported", "extra.ts#kitExtra", "a path beside a workspace package's source"],
      ["importer.ts#imported", "index.ts#nestedRoot", "a package below a grouping folder"],
      ["importer.ts#imported", "index.ts#builtRoot", "a file of build output"],
      ["importer.ts#imported", "index.ts#builtFolder", "build output of a folder's index"],
      ["importer.ts#portalImports", "by-alias.ts#byAlias", "a portal's @/ alias"],
      [
        "importer.ts#portalImports",
        "by-config.ts#byConfig",
        "a path of a portal's own configuration",
      ],
    ])("resolves %s to %s given %s", (source, target) => {
      expect(edgesBetween(source, target)).toEqual(["value x1"]);
    });

    it("resolves a type imported inside a module augmentation", () => {
      expect(
        edgesBetween("ambient-reader.ts#readsAmbient", "ambient-port.ts#AmbientPort.hoisted")
      ).toEqual(["value x1"]);
    });

    it("returns each import of the deployables that resolves to no file, once with its count", () => {
      const packages = program.unresolvedImports.filter(
        ({ cat, specifier }) => cat === "prod" && !specifier.startsWith("node:")
      );

      expect(packages).toEqual([
        { specifier: "@planted/absent", cat: "prod", count: 2 },
        { specifier: "planted-missing-package", cat: "prod", count: 1 },
      ]);
    });

    it(
      "returns the errors when a configuration, a manifest or a source file cannot be read",
      () => {
        const broken = plantTree("graph", {
          "tsconfig.base.json": '{ "compilerOptions": { "target": "ES1" } }',
          "packages/kit/package.json": "{",
          "apps/admin/tsconfig.json": "{ nothing",
        });
        const { readFile } = program.ts.sys;
        const reading = vi
          .spyOn(program.ts.sys, "readFile")
          .mockImplementation((file, encoding) =>
            file.endsWith("workers/src/bootstrap.ts") ? undefined : readFile(file, encoding)
          );
        try {
          const { errors } = buildProgram(broken.root);

          expect(errors).toEqual([
            expect.stringContaining("tsconfig.base.json: Argument for '--target' option"),
            expect.stringContaining("packages/kit/package.json: SyntaxError"),
            expect.stringContaining("apps/admin/tsconfig.json"),
            "apps/workers/src/bootstrap.ts: not in the program",
          ]);
        } finally {
          reading.mockRestore();
          broken.remove();
        }
      },
      TIMEOUT_MS
    );
  });

  describe("the nodes", () => {
    it.each(NODES)(
      "returns %s as a %s at line %i given its shape",
      (name, kind, line, lines, flags) => {
        const node = nodeAt(name);

        expect({ ...node, flags: [...node.flags].sort() }).toMatchObject({
          kind,
          line,
          lines,
          flags,
        });
      }
    );

    it("returns the id of a node as its place in the list", () => {
      expect(graph.nodes.map(({ id }) => id)).toEqual(graph.nodes.map((_, index) => index));
    });

    it("returns a static member and an instance member of one name as two nodes", () => {
      const shared = graph.nodes.filter(
        (node) => describeNode(node) === "node-shapes.ts#Members.shared"
      );

      expect(shared.map(({ line, flags }) => [line, [...flags]])).toEqual([
        [38, ["static"]],
        [39, []],
      ]);
    });

    it("returns the members of two type literals inside one owner as two nodes", () => {
      const members = graph.nodes.filter(
        (node) => describeNode(node) === "node-shapes.ts#takesTwo.sameName"
      );

      expect(members.map(({ line }) => line)).toEqual([65, 65]);
    });

    it.each(["Members.data", "PortShapes.data"])(
      "returns no node for the data member %s",
      (name) => {
        expect(graph.nodes.map(describeNode)).not.toContain(`node-shapes.ts#${name}`);
      }
    );

    it.each([
      ["node-shapes.ts#localOnly", false, "nothing exports it"],
      ["node-shapes.ts#Colour", true, "its statement exports it"],
      ["node-shapes.ts#exportedByList", true, "an export list names it"],
      ["default-target.ts#target", true, "a default export names it"],
      ["default-object.ts#default", true, "it is the default export"],
      ["index.ts#KitContext", true, "its statement exports it and another file augments it"],
    ])("returns %s with exported %s given %s", (declaration, exported) => {
      expect(nodeAt(declaration).exported).toBe(exported);
    });

    it.each([
      ["test-loaded.ts", "prod", "production loads a file named as a test"],
      ["tool-loaded.ts#toolUsed", "prod", "production loads a tooling file"],
      ["planted.test.ts#testOnlyHelper", "test", "production only reads a member its key fills"],
      ["test-shared.ts#sharedByPortal", "prod", "a portal loads a file whose place is the API's"],
      ["test-chained.ts#chained", "prod", "a loaded file named as a test loads it"],
      ["test-tooling.ts#loadedByTooling", "test", "only a tooling file loads it"],
      ["unrun-tool.ts#toolValue", "tooling", "no production file loads it"],
      ["ambient.d.ts#global", "decl", "it is a declaration file"],
    ])("returns %s in category %s given that %s", (declaration, category) => {
      expect(nodeAt(declaration).cat).toBe(category);
    });
  });

  describe("the edges", () => {
    it.each(EDGES)("returns the edges from %s to %s as %j given %s", (source, target, edges) => {
      expect(edgesBetween(source, target)).toEqual(edges);
    });

    it.each(FLOWS)(
      "links the port's member to %s's as %j when the instance %s",
      (holder, edges) => {
        expect(edgesBetween("structural.ts#SlotPort.slot", `structural.ts#${holder}.slot`)).toEqual(
          edges
        );
      }
    );

    it.each([
      [
        "casts-and-loads.ts#CastPort.cast",
        "casts-and-loads.ts#CastImpl.cast",
        "a cast through unknown",
      ],
      [
        "casts-and-loads.ts#CastPort.cast",
        "casts-and-loads.ts#AnyCastImpl.cast",
        "a cast to any in a typed slot",
      ],
      [
        "casts-and-loads.ts#AnonUser.send",
        "casts-and-loads.ts#AnonSender.send",
        "a type literal's member",
      ],
      ["cases.ts#PlantedPort.send", "cases.ts#PlantedAdapter.send", "the values of a Record"],
      ["cases.ts#PlantedCtorPort.go", "cases.ts#PlantedCtorImpl.go", "what a constructor builds"],
      ["cases.ts#DiPort.run", "cases.ts#DiImpl.run", "what a token's factory builds"],
      ["page.tsx#Child.onSave", "page.tsx#JsxProps.onSave", "an instance spread into JSX props"],
    ])("links %s to %s given %s", (port, implementation) => {
      expect(edgesBetween(port, implementation)).toEqual(["impl struct x1"]);
    });

    it.each([
      ["carriers.ts#ByThis.slot", "this"],
      ["carriers.ts#ByCall.slot", "a call"],
      ["carriers.ts#ByMember.slot", "a member read"],
      ["carriers.ts#ByElement.slot", "a read by a literal key"],
      ["carriers.ts#ByAwait.slot", "an awaited value"],
      ["carriers.ts#ByParentheses.slot", "parentheses"],
      ["carriers.ts#ByConditional.slot", "a conditional"],
      ["carriers.ts#ByOperator.slot", "a logical operator"],
      ["carriers.ts#ByNonNull.slot", "a non-null assertion"],
      ["carriers.ts#ByAssertion.slot", "an assertion"],
      ["carriers.ts#BySatisfies.slot", "a satisfies check"],
      ["carriers.ts#InDefault.slot", "a parameter's default"],
      ["carriers.ts#InField.slot", "a typed field's value"],
      ["carriers.ts#InOptionalSink.slot", "a constraint that is a union"],
      ["carriers.ts#InChain.slot", "a chain of three assertions"],
      ["carriers.ts#InYield.slot", "a yielded value"],
      ["carriers.ts#InKey.slot", "a key of an inline object"],
      ["page.tsx#InJsxProp.slot", "a JSX attribute's value"],
    ])("links the port's member to %s given %s", (implementation) => {
      expect(edgesBetween("structural.ts#SlotPort.slot", implementation)).toEqual([
        "impl struct x1",
      ]);
    });

    it.each([
      ["InWideSlot", "of a slot wider than any port"],
      ["InWideTable", "past the width of a port that fills an index signature"],
    ])("links nothing to %s's member through a property %s", (holder) => {
      expect(edgesBetween("structural.ts#SlotPort.slot", `wide.ts#${holder}.slot`)).toEqual([]);
    });

    it("links nothing to the type in the middle of a chain of assertions", () => {
      expect(edgesBetween("structural.ts#MiddlePort.slot", "carriers.ts#InChain.slot")).toEqual([]);
    });

    it("links nothing to the value of a static field with no type of its own", () => {
      expect(edgesBetween("structural.ts#SlotPort.slot", "carriers.ts#InStaticField.slot")).toEqual(
        []
      );
    });

    it("links nothing to a double a test registers under a token production resolves", () => {
      expect(
        edgesBetween("structural.ts#SlotPort.slot", "container.test.ts#RegisteredDouble.slot")
      ).toEqual([]);
    });

    it("returns the first place of a repeated reference as its site", () => {
      const [from, to] = ["repeats", "localTarget"].map(
        (name) => nodeAt(`edge-shapes.ts#${name}`).id
      );

      expect(
        graph.edges.filter(({ src, dst }) => src === from && dst === to).map(({ site }) => site)
      ).toEqual(["apps/api/src/shapes/edge-shapes.ts:76"]);
    });
  });

  describe("what the graph cannot follow", () => {
    it("returns the names read on an untyped receiver with their count", () => {
      expect(graph.untypedReads).toEqual([
        { name: "literalOnly", cat: "prod", count: 1 },
        { name: "untypedMember", cat: "prod", count: 2 },
        { name: "otherUntyped", cat: "prod", count: 1 },
      ]);
    });

    it("returns the loads whose module no literal names", () => {
      expect(graph.dynamicLoads).toEqual([
        { cat: "prod", site: "apps/api/src/shapes/loads.ts:13", text: "import(`./${name}.js`)" },
        { cat: "prod", site: "apps/api/src/shapes/loads.ts:15", text: "require('./held.js')" },
      ]);
    });

    it("returns no error and the program's unresolved imports when every file was read", () => {
      expect(graph.errors).toEqual([]);
      expect(graph.unresolvedImports).toEqual(program.unresolvedImports);
    });

    it(
      "returns the program's errors and a call of the checker that failed as errors",
      () => {
        const failing: Program = {
          ...program,
          errors: ["tsconfig.base.json: unreadable"],
          checker: new Proxy(program.checker, {
            get(checker, property, receiver) {
              if (property !== "getContextualType") return Reflect.get(checker, property, receiver);
              return () => {
                throw new Error("no contextual type");
              };
            },
          }),
        };

        const { errors } = buildSymbolGraph(failing);

        expect(errors[0]).toBe("tsconfig.base.json: unreadable");
        expect(errors).toEqual(
          expect.arrayContaining([
            "apps/api/src/shapes/default-object.ts:2: no contextual type",
            "apps/client/app/planted/spread/page.tsx:10: no contextual type",
          ])
        );
      },
      TIMEOUT_MS
    );
  });
});
