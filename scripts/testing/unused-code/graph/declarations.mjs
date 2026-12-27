// @ts-check
/**
 * @file declarations.mjs
 * @description Walks the files of a program and gives a node to each declaration the graph tells
 *   apart: a top-level declaration, a class method, a function-typed member of an interface or of a
 *   type literal, a key of a top-level object literal and a member of an enum. Everything else
 *   belongs to the nearest node around it.
 * @layer infrastructure
 */
import ts from "typescript";
import { NodeIndex } from "./node-index.mjs";
import { aliasedLiterals, callsWhenLoaded, declaredValue, isFunctionValue } from "./syntax.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./failures.mjs").Attempt} Attempt */
/** @typedef {import("./node-index.mjs").GraphNode} GraphNode */
/** @typedef {import("./type-queries.mjs").TypeQueries} TypeQueries */

/**
 * @typedef {object} Declarations
 * @property {NodeIndex} index - The nodes, and the way from the code to them.
 * @property {{ declaration: ts.ClassLikeDeclaration, node: GraphNode }[]} classes - The classes.
 * @property {ts.InterfaceDeclaration[]} interfaces - The interfaces.
 * @property {ts.ObjectLiteralExpression[]} tables - The object literals whose keys are nodes.
 * @property {Set<GraphNode>} keyed - The nodes that hold one of those object literals.
 * @property {Set<ts.TypeLiteralNode>} aliased - The type literals whose members an alias owns.
 * @property {Map<ts.TypeLiteralNode, GraphNode[]>} anonymous - The members of every other literal.
 */

/**
 * @description Gives a node to every declaration of the program's own files.
 * @param {TreeProgram} program - The program.
 * @param {TypeQueries} types - The questions to its checker.
 * @param {Attempt} attempt - Runs the reading of one statement or file.
 * @returns {Declarations} The nodes and the declarations the edges are read from.
 */
export function collectDeclarations(program, types, attempt) {
  /** @type {Declarations} */
  const found = {
    index: new NodeIndex(program),
    classes: [],
    interfaces: [],
    tables: [],
    keyed: new Set(),
    aliased: new Set(),
    anonymous: new Map(),
  };
  const collector = new DeclarationCollector(found, types);
  for (const sourceFile of program.repoFiles) {
    found.index.addModule(sourceFile);
    for (const statement of sourceFile.statements) {
      attempt(statement, () => collector.statement(statement));
    }
  }
  // Only once every alias is known can a literal be told to have none.
  for (const sourceFile of program.repoFiles) {
    attempt(sourceFile, () => collector.anonymousLiterals(sourceFile));
  }
  for (const sourceFile of program.repoFiles) {
    attempt(sourceFile, () => markExported(program.checker, types, found.index, sourceFile));
  }
  return found;
}

/**
 * @description Marks what a module exports through a list or a default export, which no modifier of
 *   the declaration shows.
 * @param {ts.TypeChecker} checker - The program's checker.
 * @param {TypeQueries} types - The questions to it.
 * @param {NodeIndex} index - The nodes.
 * @param {ts.SourceFile} sourceFile - The module.
 */
function markExported(checker, types, index, sourceFile) {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return;
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const node = index.ofSymbol(types.unaliased(exported));
    if (node) node.exported = true;
  }
}

/** Reads one kind of statement per method into the declarations found. */
class DeclarationCollector {
  /** @type {Declarations} */
  #found;
  /** @type {TypeQueries} */
  #types;

  /**
   * @param {Declarations} found - Receives what is declared.
   * @param {TypeQueries} types - The questions to the checker.
   */
  constructor(found, types) {
    this.#found = found;
    this.#types = types;
  }

  /**
   * @method statement
   * @description Adds the nodes of a top-level statement.
   * @param {ts.Statement} statement - The statement.
   */
  statement(statement) {
    const { index } = this.#found;
    if (ts.isFunctionDeclaration(statement)) {
      index.addTopLevel("function", statement, statement.name?.text ?? "default");
    } else if (ts.isClassDeclaration(statement)) {
      this.#class(
        statement,
        index.addTopLevel("class", statement, statement.name?.text ?? "default")
      );
    } else if (ts.isInterfaceDeclaration(statement)) {
      const node = index.addTopLevel("interface", statement, statement.name.text);
      this.#callableMembers(statement.members, node);
      this.#found.interfaces.push(statement);
    } else if (ts.isTypeAliasDeclaration(statement)) this.#alias(statement);
    else if (ts.isEnumDeclaration(statement)) {
      const node = index.addTopLevel("enum", statement, statement.name.text);
      for (const member of statement.members) index.addMember("enum-member", node, member);
    } else if (ts.isModuleDeclaration(statement)) this.#namespace(statement);
    else if (ts.isVariableStatement(statement)) {
      statement.declarationList.declarations.forEach((declaration) => this.#variable(declaration));
    } else if (ts.isExportAssignment(statement) && !ts.isIdentifier(statement.expression)) {
      this.#table(declaredValue(statement.expression), index.addDefaultExport(statement));
    }
  }

  /**
   * @method anonymousLiterals
   * @description Adds the function-typed members of every type literal no alias names. A call
   *   through such a member reaches whatever flows into the literal, as a port's member does.
   * @param {ts.Node} root - The node to look inside.
   */
  anonymousLiterals(root) {
    if (ts.isTypeLiteralNode(root) && !this.#found.aliased.has(root)) this.#anonymous(root);
    ts.forEachChild(root, (child) => this.anonymousLiterals(child));
  }

  /** @param {ts.TypeLiteralNode} literal */
  #anonymous(literal) {
    const { index, anonymous } = this.#found;
    const owner = index.ownerOf(literal);
    if (!owner) return;
    for (const member of literal.members) {
      if (!this.#isCallable(member)) continue;
      const node = index.addAnonymousMember(owner, literal, member);
      if (node) anonymous.set(literal, [...(anonymous.get(literal) ?? []), node]);
    }
  }

  /** @type {(declaration: ts.ClassLikeDeclaration, node: GraphNode) => void} */
  #class(declaration, node) {
    this.#found.classes.push({ declaration, node });
    for (const member of declaration.members) {
      const isMethod =
        ts.isMethodDeclaration(member) ||
        ts.isAccessor(member) ||
        (ts.isPropertyDeclaration(member) && isFunctionValue(member.initializer));
      if (isMethod) this.#found.index.addMember("method", node, member);
    }
  }

  /** @type {(members: readonly ts.TypeElement[], node: GraphNode) => void} */
  #callableMembers(members, node) {
    for (const member of members) {
      if (this.#isCallable(member)) this.#found.index.addMember("port-method", node, member);
    }
  }

  /** @param {ts.TypeElement} member */
  #isCallable(member) {
    return (
      ts.isMethodSignature(member) ||
      (ts.isPropertySignature(member) && this.#types.isFunctionTyped(member))
    );
  }

  /** @param {ts.TypeAliasDeclaration} statement */
  #alias(statement) {
    const node = this.#found.index.addTopLevel("type", statement, statement.name.text);
    for (const literal of aliasedLiterals(statement.type)) {
      this.#found.aliased.add(literal);
      this.#callableMembers(literal.members, node);
    }
  }

  /**
   * An augmentation acts on every file of the program and no code names it, so it carries a flag the
   * sweep takes as a root.
   * @param {ts.ModuleDeclaration} statement
   */
  #namespace(statement) {
    const node = this.#found.index.addTopLevel("namespace", statement, statement.name.text);
    const isGlobal = (statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
    if (isGlobal || ts.isStringLiteral(statement.name)) node.flags.add("augmentation");
  }

  /** @param {ts.VariableDeclaration} declaration */
  #variable(declaration) {
    if (!ts.isIdentifier(declaration.name)) {
      this.#destructured(declaration.name);
      return;
    }
    const value = declaredValue(declaration.initializer);
    const kind = isFunctionValue(value) ? "function" : "const";
    const node = this.#found.index.addTopLevel(kind, declaration, declaration.name.text);
    if (kind === "const" && callsWhenLoaded(declaration.initializer)) node.flags.add("init-calls");
    if (value && ts.isClassExpression(value)) {
      node.kind = "class";
      this.#class(value, node);
    } else this.#table(value, node);
  }

  /** @param {ts.BindingPattern} pattern */
  #destructured(pattern) {
    for (const element of pattern.elements) {
      if (ts.isOmittedExpression(element)) continue;
      if (ts.isIdentifier(element.name)) {
        const node = this.#found.index.addTopLevel("const", element, element.name.text);
        node.flags.add("destructured");
      } else this.#destructured(element.name);
    }
  }

  /** @type {(value: ts.Expression | undefined, node: GraphNode) => void} */
  #table(value, node) {
    if (!value || !ts.isObjectLiteralExpression(value)) return;
    this.#found.keyed.add(node);
    this.#found.tables.push(value);
    for (const property of value.properties) {
      if (ts.isSpreadAssignment(property)) node.flags.add("spread");
      else this.#found.index.addMember("key", node, property);
    }
  }
}
