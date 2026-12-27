// @ts-check
/**
 * @file symbol-graph.mjs
 * @description The symbol graph of a tree: who refers to what, at the grain of a declaration. It
 *   only records. What a deployable reaches is the sweep's to decide, and a test is a node like any
 *   other here.
 *
 *   NODES. One per module (its top-level statements), per top-level declaration, per class method,
 *   per function-typed member of an interface, of an aliased type literal (`port-method`) or of any
 *   other type literal (the same, flagged `anon` and owned by the nearest node around the literal),
 *   per key of a top-level object literal and per enum member. Everything else (locals, nested
 *   functions, constructors, data properties) belongs to the nearest node around it.
 *
 *   FLAGS. `ambient`: written with `declare`, so it has no value at run time. `augmentation`: a
 *   `declare global` or a `declare module "x"`, which nothing names and which acts on the whole
 *   program. `test-named` and `tooling-named`: a file named as a test or as tooling that production
 *   loads, and so takes production's category. `extern-impl` and `extern-base`: a member that
 *   implements one of a library, and a class that extends a library's. `init-calls`: a constant
 *   whose initializer runs a call when the module loads. `spread`: a keyed constant that takes in
 *   the keys of another. `destructured`, `default-export`, `merged-<kind>`, `static`, `private`,
 *   `protected`, `abstract`, `computed` and `anon` say how it is declared.
 *
 *   EDGES, by kind:
 *   - `value`: the source refers to the target in a position that runs;
 *   - `type`: the reference is in a type position, or the target is an interface or a type;
 *   - `whole`: a keyed container (an object literal constant, an enum) is used as a whole, so any
 *     of its keys may be reached;
 *   - `dyn`: a container is indexed with a key no type names;
 *   - `import`: the source loads the target module, by an import that is not erased or `import()`;
 *   - `reexport`: a module hands the target on under a name of its own;
 *   - `impl`: the target member implements or overrides the source member, by heritage, by an object
 *     literal in a typed place, or by the shape of a value that flows into a typed slot;
 *   - `provide`: an inline object literal supplies the member of a port;
 *   - `fills`: the source reads a data member of a declared type, and the target is a key that fills
 *     that member in a constant declared with the type.
 *   `ctx` holds the call a reference is an argument of (`callee#index`), or the rule that made the
 *   edge: `heritage`, `objlit`, `struct`, `ns-whole`, `dyn`, `import()`.
 *
 *   WHAT IT CANNOT FOLLOW is listed and never dropped: a name read on a receiver the checker cannot
 *   type, a load whose module no literal names, an import that resolves to no file. A place the
 *   checker failed on goes to `errors`, beside those of the program.
 * @layer infrastructure
 */
import ts from "typescript";
import { collectDeclarations } from "./graph/declarations.mjs";
import { EdgeList } from "./graph/edge-list.mjs";
import { attemptsOver } from "./graph/failures.mjs";
import { ImplementationReader, membersFilledByKeys } from "./graph/implementations.mjs";
import { ModuleLoads } from "./graph/module-loads.mjs";
import { adoptLoadedFiles } from "./graph/production-loads.mjs";
import { ReferenceReader } from "./graph/references.mjs";
import { StructuralLinks } from "./graph/structural-links.mjs";
import { TokenSeam } from "./graph/token-seam.mjs";
import { TypeQueries } from "./graph/type-queries.mjs";
import { linkAssertedValue, linkFlowingValue, linkSpreadProps } from "./graph/value-flow.mjs";

/** @typedef {import("./program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./graph/node-index.mjs").GraphNode} Node */
/** @typedef {import("./graph/edge-list.mjs").GraphEdge} Edge */
/** @typedef {import("./graph/references.mjs").UntypedRead} UntypedRead */
/** @typedef {import("./graph/module-loads.mjs").DynamicLoad} DynamicLoad */
/** @typedef {import("./graph/module-resolution.mjs").UnresolvedImport} UnresolvedImport */

/**
 * @typedef {object} SymbolGraph
 * @property {Node[]} nodes - The nodes; the id of each is its index.
 * @property {Edge[]} edges - The edges.
 * @property {UntypedRead[]} untypedReads - Names read on a receiver the checker cannot type.
 * @property {DynamicLoad[]} dynamicLoads - Loads whose module no literal names.
 * @property {UnresolvedImport[]} unresolvedImports - Imports that resolve to no file.
 * @property {string[]} errors - What was not read: a graph with errors holds less than the tree.
 */

/**
 * @typedef {object} Readers
 * @property {TreeProgram} program - The program.
 * @property {ImplementationReader} implementations - Links by name.
 * @property {StructuralLinks} structure - Links by shape.
 * @property {ReferenceReader} references - Reads names.
 * @property {ModuleLoads} loads - Reads loads.
 * @property {TokenSeam} tokens - Keeps the container's calls.
 */

/**
 * @description Whether a statement's names are declarations and not references: an import, a
 *   re-export, and the default export of a name.
 * @param {ts.Node} node - The node.
 * @returns {boolean} True when nothing inside it refers to anything.
 */
const holdsNoReference = (node) =>
  ts.isImportDeclaration(node) ||
  ts.isExportDeclaration(node) ||
  ts.isImportEqualsDeclaration(node) ||
  (ts.isExportAssignment(node) && ts.isIdentifier(node.expression));

/**
 * @description Reads `({ save: run } = repository)`: a destructuring assignment reads the members it
 *   names, and no type of its own links them.
 * @param {Readers} readers - The readers.
 * @param {ts.BinaryExpression} assignment - The expression; any other operator is left alone.
 */
function readAssignedMembers({ program, references }, assignment) {
  if (assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
  let pattern = assignment.left;
  while (ts.isParenthesizedExpression(pattern)) pattern = pattern.expression;
  if (!ts.isObjectLiteralExpression(pattern)) return;
  const type = program.checker.getTypeAtLocation(assignment.right);
  for (const { name } of pattern.properties) {
    if (name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name))) {
      references.membersNamed(name, type, name.text);
    }
  }
}

/**
 * @description Reads the edges one node of the code makes by itself. The order is the order the
 *   structural links meet each pair of types, which decides the place an edge is shown at.
 * @param {Readers} readers - The readers.
 * @param {ts.Node} node - The node.
 */
function readNode(readers, node) {
  const { program, implementations, structure, references, loads, tokens } = readers;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) loads.statement(node);
  if (holdsNoReference(node)) return;

  if (ts.isCallExpression(node)) {
    loads.call(node);
    tokens.note(node);
  } else if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    linkAssertedValue(program, structure, node);
  } else if (ts.isBinaryExpression(node)) readAssignedMembers(readers, node);
  else if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) references.identifier(node);
  else if (ts.isObjectLiteralExpression(node)) implementations.objectLiteral(node, structure);
  else if (ts.isElementAccessExpression(node)) references.elementAccess(node);
  else if (ts.isJsxSpreadAttribute(node)) linkSpreadProps(program, structure, node);
  else if (ts.isLiteralTypeNode(node) && ts.isIndexedAccessTypeNode(node.parent)) {
    const { literal } = node;
    if (ts.isStringLiteralLike(literal)) {
      references.symbol(literal, program.checker.getSymbolAtLocation(literal), "type");
    }
  }
  linkFlowingValue(program, structure, node);
}

/**
 * @description Builds the symbol graph of a program.
 * @param {TreeProgram} program - The program.
 * @returns {SymbolGraph} The graph, and what it could not follow or read.
 */
export function buildSymbolGraph(program) {
  const errors = [...program.errors];
  const attempt = attemptsOver(program, errors);
  const types = new TypeQueries(program);
  const declarations = collectDeclarations(program, types, attempt);
  const edges = new EdgeList(program);
  const parts = { program, declarations, types, edges };
  const implementations = new ImplementationReader(parts);
  const structure = new StructuralLinks({ ...parts, implementations });

  for (const { declaration, node } of declarations.classes) {
    attempt(declaration, () => implementations.classHeritage(declaration, node));
  }
  for (const declaration of declarations.interfaces) {
    attempt(declaration, () => implementations.interfaceHeritage(declaration));
  }

  const filled = membersFilledByKeys(parts, attempt);
  const references = new ReferenceReader({ ...parts, filled });
  const loads = new ModuleLoads({ ...parts, references });
  const tokens = new TokenSeam(program, types);
  const readers = { program, implementations, structure, references, loads, tokens };
  /** @param {ts.Node} node */
  const visit = (node) => {
    attempt(node, () => readNode(readers, node));
    if (!holdsNoReference(node)) ts.forEachChild(node, visit);
  };
  program.repoFiles.forEach(visit);

  adoptLoadedFiles(declarations.index.nodes, edges.all());
  tokens.link(structure, attempt);

  return {
    nodes: declarations.index.nodes,
    edges: edges.all(),
    untypedReads: references.untypedReads(),
    dynamicLoads: loads.dynamic,
    unresolvedImports: program.unresolvedImports,
    errors,
  };
}
