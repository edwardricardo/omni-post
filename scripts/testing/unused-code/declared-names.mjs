// @ts-check
/**
 * @file declared-names.mjs
 * @description The things the code declares by name and uses by name, which the symbol graph alone
 *   does not judge: container tokens, domain events, commands and environment variables.
 *
 *   Each reading gives places, never verdicts: whether a place counts is decided by what reaches
 *   it. A catalogue that is not found where it is declared, a subscription whose event cannot be
 *   read and a registration of a command handler whose command cannot be read are errors, never an
 *   empty answer: a renamed constant must not read as "nothing is declared".
 *
 *   A name the code builds is read when it is a template with one hole that a parameter of the
 *   enclosing function fills, for each call of that function in the same file that passes a string
 *   literal there. Any other computed name stands under its own text.
 * @layer infrastructure
 */
import ts from "typescript";
import { schemaNames } from "../../deployment/lib/schema-names.mjs";

/** @typedef {import("./program.mjs").TreeProgram} TreeProgram */

/**
 * @typedef {object} Place
 * @property {string} file
 * @property {number} line
 */

/** @typedef {Place & { name: string }} NamedPlace */

/**
 * @typedef {object} DeclaredNames
 * @property {NamedPlace[]} tokens The keys of the container's token table.
 * @property {NamedPlace[]} registrations Each registration, by its token.
 * @property {NamedPlace[]} tokenReads Each read of a token, its registration aside.
 * @property {(NamedPlace & { type: string })[]} events Each domain event class with its type.
 * @property {NamedPlace[]} subscriptions Each event type a dispatcher is given a handler for.
 * @property {NamedPlace[]} commands Each command, by its key; the place is its declaration.
 * @property {NamedPlace[]} commandHandlers Each command a registration gives a handler to; the place
 *   is the registration.
 * @property {Set<string>} variables The variables the validated modules declare.
 * @property {NamedPlace[]} variableReads Each read of `process.env`, by name.
 * @property {string[]} errors What could not be read.
 */

const TOKENS = { name: "TOKENS", file: "apps/api/src/infrastructure/container/types.ts" };
const COMMANDS = { name: "POST_COMMANDS", file: "packages/shared/src/cqrs.ts" };
const EVENT_BASE = "BaseDomainEvent";
const DISPATCHER = /EventDispatcher$/;
/** The environment as the code writes it; under another name it is not read. */
const ENVIRONMENT = /^(globalThis\.)?process(\??\.env|\[["']env["']\])$/;
const REGISTER = /^register(Instance|Singleton)?$/;

/** The modules that validate the environment, one per deployable. */
const ENVIRONMENT_MODULES = Object.freeze([
  "apps/api/src/config/env.ts",
  "apps/workers/src/config/env.ts",
  "apps/admin/lib/env.ts",
  "apps/client/lib/env.ts",
]);

const PRODUCTION_FILE = /^(apps|packages|infra)\//;
const OTHER_FILE =
  /\.config\.[mc]?[jt]s$|(^|\/)(scripts|\.storybook)\/|(^|\/)(playwright|vitest)[-.]|^packages\/eslint-plugin-[a-z]+\//;

/**
 * @description An expression without the wrappers that change no value.
 * @param {ts.Expression | undefined} expression
 * @returns {ts.Expression | undefined}
 */
function unwrap(expression) {
  let inner = expression;
  while (inner !== undefined) {
    if (
      ts.isAsExpression(inner) ||
      ts.isSatisfiesExpression(inner) ||
      ts.isNonNullExpression(inner) ||
      ts.isParenthesizedExpression(inner)
    ) {
      inner = inner.expression;
    } else if (ts.isCallExpression(inner) && inner.expression.getText() === "Object.freeze") {
      inner = inner.arguments[0];
    } else {
      return inner;
    }
  }
  return undefined;
}

/** @param {ts.Node} name */
const textOfName = (name) =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)
    ? name.text
    : name.getText();

/**
 * @param {ts.Node} root
 * @param {(node: ts.Node) => void} visitor
 */
function walk(root, visitor) {
  visitor(root);
  ts.forEachChild(root, (child) => walk(child, visitor));
}

/**
 * @description The value a class gives one of its properties where it declares it.
 * @param {ts.ClassDeclaration} node
 * @param {string} name
 * @returns {ts.Expression | undefined}
 */
function initialValueOf(node, name) {
  const property = node.members
    .filter(ts.isPropertyDeclaration)
    .find((member) => textOfName(member.name) === name);
  return unwrap(property?.initializer);
}

/**
 * @description The expressions a function returns, those of the functions inside it aside.
 * @param {ts.Node | undefined} declaration
 * @returns {ts.Expression[]}
 */
function returnedBy(declaration) {
  if (declaration === undefined || !ts.isFunctionLike(declaration)) return [];
  const body = "body" in declaration ? declaration.body : undefined;
  if (body === undefined || !ts.isBlock(body)) return body === undefined ? [] : [body];
  /** @type {ts.Expression[]} */
  const returned = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) returned.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return returned;
}

/**
 * @description The list a callback goes over, for the parameter of a function given to `forEach`.
 * @param {ts.ParameterDeclaration} parameter
 * @returns {ts.Expression | undefined}
 */
function listVisitedBy(parameter) {
  const callback = parameter.parent;
  const call = callback.parent;
  return ts.isCallExpression(call) &&
    callback.parameters[0] === parameter &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "forEach"
    ? call.expression.expression
    : undefined;
}

/** The reading of one program. */
class NameReader {
  /** @param {TreeProgram} program */
  constructor(program) {
    this.program = program;
    /** @type {Set<ts.Node>} The token each registration gives, which is no read of it. */
    this.registering = new Set();
    /** @type {DeclaredNames} */
    this.names = {
      tokens: [],
      registrations: [],
      tokenReads: [],
      events: [],
      subscriptions: [],
      commands: [],
      commandHandlers: [],
      variables: new Set(),
      variableReads: [],
      errors: [],
    };
  }

  /**
   * @param {ts.Node} node
   * @returns {Place}
   */
  placeOf(node) {
    const source = node.getSourceFile();
    return {
      file: this.program.relative(source.fileName),
      line: this.program.lineOf(source, node.getStart(source)),
    };
  }

  /**
   * @param {ts.Node} node
   * @param {string} problem
   */
  refuse(node, problem) {
    const { file, line } = this.placeOf(node);
    this.names.errors.push(`${file}:${String(line)} ${problem}`);
  }

  /** @returns {DeclaredNames} */
  read() {
    for (const source of this.program.repoFiles) {
      const file = this.program.relative(source.fileName);
      if (this.program.categoryOf(file) === "test") continue;
      if (!PRODUCTION_FILE.test(file) || OTHER_FILE.test(file)) continue;
      walk(source, (node) => this.visit(node));
    }
    this.readCatalogue(TOKENS, this.names.tokens);
    this.readCatalogue(COMMANDS, this.names.commands);
    this.readEnvironmentModules();
    return this.names;
  }

  /** @param {ts.Node} node */
  visit(node) {
    if (ts.isClassDeclaration(node)) this.visitClass(node);
    else if (ts.isCallExpression(node)) this.visitCall(node);
    else if (ts.isPropertyAccessExpression(node)) {
      this.visitTokenRead(node, node.expression, node.name.text);
      if (ENVIRONMENT.test(node.getText())) this.visitEnvironment(node);
    } else if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      const name = ts.isStringLiteralLike(key) ? key.text : `<${key.getText()}>`;
      this.visitTokenRead(node, node.expression, name);
      if (ENVIRONMENT.test(node.getText())) this.visitEnvironment(node);
    }
  }

  /**
   * @param {ts.Node} node
   * @param {ts.Expression} container
   * @param {string} name
   */
  visitTokenRead(node, container, name) {
    if (this.registering.has(node)) return;
    if (ts.isIdentifier(container) && container.text === TOKENS.name) {
      this.names.tokenReads.push({ name, ...this.placeOf(node) });
    }
  }

  /** @param {ts.ClassDeclaration} node */
  visitClass(node) {
    const extendsEvent = node.heritageClauses?.some((clause) =>
      clause.types.some((type) => type.expression.getText() === EVENT_BASE)
    );
    if (extendsEvent !== true || node.name === undefined) return;
    const type = initialValueOf(node, "eventType");
    if (type === undefined || !ts.isStringLiteralLike(type)) {
      this.refuse(node, `the event ${node.name.text} declares no literal eventType`);
      return;
    }
    this.names.events.push({ name: node.name.text, type: type.text, ...this.placeOf(node) });
  }

  /** @param {ts.CallExpression} node */
  visitCall(node) {
    if (!ts.isPropertyAccessExpression(node.expression)) return;
    const { name: method, expression: receiver } = node.expression;
    const [first] = node.arguments;
    if (first === undefined) return;
    if (method.text === "registerCommandHandler") this.visitHandler(node, first);
    if (!REGISTER.test(method.text)) return;
    if (ts.isPropertyAccessExpression(first) && first.expression.getText() === TOKENS.name) {
      this.names.registrations.push({ name: first.name.text, ...this.placeOf(node) });
      this.registering.add(first);
    } else if (method.text === "register" && this.isDispatcher(receiver)) {
      const types = this.stringsOf(first);
      if (types === undefined) this.refuse(node, `subscribes to ${first.getText()}, not readable`);
      for (const name of types ?? []) {
        this.names.subscriptions.push({ name, ...this.placeOf(node) });
      }
    }
  }

  /**
   * @description Reads which commands a registration gives a handler to. A handler class that is
   *   built and never registered handles nothing, so the class is followed from the registration.
   * @param {ts.CallExpression} node
   * @param {ts.Expression} handler
   */
  visitHandler(node, handler) {
    const commands = this.classesOf(handler)?.map((declaration) => {
      const command = initialValueOf(declaration, "commandType");
      return command !== undefined &&
        ts.isPropertyAccessExpression(command) &&
        command.expression.getText() === COMMANDS.name
        ? command.name.text
        : undefined;
    });
    if (commands === undefined || commands.length === 0 || commands.includes(undefined)) {
      this.refuse(node, `registers ${handler.getText()}, whose command is not readable`);
      return;
    }
    for (const name of commands) {
      if (name !== undefined) this.names.commandHandlers.push({ name, ...this.placeOf(node) });
    }
  }

  /**
   * @description The classes an expression holds instances of: `new X()`, a list, a constant, the
   *   variable of a loop or of a `forEach` over a list, and what a function of the repository
   *   returns.
   * @param {ts.Expression | undefined} expression
   * @returns {ts.ClassDeclaration[] | undefined} Nothing when a part of it cannot be read.
   */
  classesOf(expression) {
    const value = unwrap(expression);
    if (value === undefined) return undefined;
    if (ts.isNewExpression(value)) {
      const declaration = this.declarationOf(value.expression);
      return declaration !== undefined && ts.isClassDeclaration(declaration)
        ? [declaration]
        : undefined;
    }
    if (ts.isArrayLiteralExpression(value)) return this.classesOfAll(value.elements);
    if (ts.isCallExpression(value)) {
      const returned = returnedBy(this.program.checker.getResolvedSignature(value)?.declaration);
      return returned.length === 0 ? undefined : this.classesOfAll(returned);
    }
    if (!ts.isIdentifier(value)) return undefined;
    const declaration = this.declarationOf(value);
    return declaration !== undefined && ts.isParameter(declaration)
      ? this.classesOf(listVisitedBy(declaration))
      : this.classesOf(this.initializerOf(value));
  }

  /**
   * @param {readonly ts.Expression[]} expressions
   * @returns {ts.ClassDeclaration[] | undefined}
   */
  classesOfAll(expressions) {
    const parts = expressions.map((expression) => this.classesOf(expression));
    return parts.every((part) => part !== undefined) ? parts.flat() : undefined;
  }

  /**
   * @description Where a name is declared, an import followed to its declaration.
   * @param {ts.Node} name
   * @returns {ts.Declaration | undefined}
   */
  declarationOf(name) {
    const { checker } = this.program;
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol === undefined) return undefined;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    return target.valueDeclaration;
  }

  /** @param {ts.Expression} receiver */
  isDispatcher(receiver) {
    const { checker } = this.program;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
    return DISPATCHER.test(type.getSymbol()?.name ?? "");
  }

  /**
   * @description The strings an expression can hold: a literal, the variable of a loop over a
   *   constant list, a constant list, or the keys of a constant object.
   * @param {ts.Expression | undefined} expression
   * @returns {string[] | undefined} Nothing when a part of it cannot be read.
   */
  stringsOf(expression) {
    const value = unwrap(expression);
    if (value === undefined) return undefined;
    if (ts.isStringLiteralLike(value)) return [value.text];
    if (ts.isArrayLiteralExpression(value)) {
      const parts = value.elements.map((element) => this.stringsOf(element));
      return parts.every((part) => part !== undefined) ? parts.flat() : undefined;
    }
    if (ts.isCallExpression(value) && value.expression.getText() === "Object.keys") {
      const object = unwrap(value.arguments[0]);
      const literal = object && ts.isIdentifier(object) ? this.initializerOf(object) : object;
      return literal !== undefined && ts.isObjectLiteralExpression(literal)
        ? this.keysOf(literal)
        : undefined;
    }
    return ts.isIdentifier(value) ? this.stringsOf(this.initializerOf(value)) : undefined;
  }

  /**
   * @param {ts.ObjectLiteralExpression} literal
   * @returns {string[] | undefined}
   */
  keysOf(literal) {
    const keys = literal.properties.map((property) =>
      property.name === undefined || ts.isComputedPropertyName(property.name)
        ? undefined
        : textOfName(property.name)
    );
    return keys.every((key) => key !== undefined) ? keys : undefined;
  }

  /**
   * @description What a constant holds, an import followed to its declaration; for the variable of
   *   a loop, the list it runs over.
   * @param {ts.Identifier} name
   * @returns {ts.Expression | undefined}
   */
  initializerOf(name) {
    const declaration = this.declarationOf(name);
    if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return undefined;
    if (!(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return undefined;
    const loop = declaration.parent.parent;
    return unwrap(ts.isForOfStatement(loop) ? loop.expression : declaration.initializer);
  }

  /** @param {ts.PropertyAccessExpression | ts.ElementAccessExpression} node The environment. */
  visitEnvironment(node) {
    const { parent } = node;
    const place = this.placeOf(node);
    /** @param {string} name */
    const add = (name) => this.names.variableReads.push({ name, ...place });
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) add(parent.name.text);
    else if (ts.isElementAccessExpression(parent) && parent.expression === node) {
      const key = parent.argumentExpression;
      const built = this.builtNames(key);
      const held = built.length > 0 ? built : this.stringsOf(key);
      (held ?? [`<${key.getText()}>`]).forEach(add);
    } else if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
      for (const element of parent.name.elements)
        add(textOfName(element.propertyName ?? element.name));
    }
  }

  /**
   * @param {ts.Expression} key
   * @returns {string[]}
   */
  builtNames(key) {
    const template = ts.isIdentifier(key) ? this.initializerOf(key) : unwrap(key);
    if (template === undefined || !ts.isTemplateExpression(template)) return [];
    const [span, ...others] = template.templateSpans;
    if (span === undefined || others.length > 0 || !ts.isIdentifier(span.expression)) return [];
    const parameter = this.program.checker.getSymbolAtLocation(span.expression)?.valueDeclaration;
    if (parameter === undefined || !ts.isParameter(parameter)) return [];
    const owner = parameter.parent;
    const position = owner.parameters.indexOf(parameter);
    const name =
      owner.name ?? (ts.isVariableDeclaration(owner.parent) ? owner.parent.name : undefined);
    if (name === undefined || !ts.isIdentifier(name)) return [];
    /** @type {Set<string>} */
    const built = new Set();
    walk(key.getSourceFile(), (node) => {
      if (!ts.isCallExpression(node)) return;
      const called = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : node.expression.getText();
      const argument = node.arguments[position];
      if (called !== name.text || argument === undefined || !ts.isStringLiteralLike(argument))
        return;
      built.add(template.head.text + argument.text + span.literal.text);
    });
    return [...built];
  }

  /**
   * @param {{ name: string, file: string }} catalogue
   * @param {NamedPlace[]} into
   */
  readCatalogue({ name, file }, into) {
    const source = this.sourceOf(file);
    const declaration = source?.statements
      .filter(ts.isVariableStatement)
      .flatMap((statement) => [...statement.declarationList.declarations])
      .find((item) => ts.isIdentifier(item.name) && item.name.text === name);
    const literal = unwrap(declaration?.initializer);
    if (literal === undefined || !ts.isObjectLiteralExpression(literal)) {
      this.names.errors.push(`${file} declares no object ${name}`);
      return;
    }
    for (const property of literal.properties) {
      if (property.name === undefined) this.refuse(property, `${name} is not a list of keys`);
      else into.push({ name: textOfName(property.name), ...this.placeOf(property) });
    }
    if (literal.properties.length === 0) this.names.errors.push(`${file} declares ${name} empty`);
  }

  /**
   * @param {string} file
   * @returns {ts.SourceFile | undefined}
   */
  sourceOf(file) {
    return this.program.repoFiles.find((source) => this.program.relative(source.fileName) === file);
  }

  readEnvironmentModules() {
    for (const file of ENVIRONMENT_MODULES) {
      const source = this.sourceOf(file);
      if (source === undefined) {
        this.names.errors.push(`${file} is not in the program`);
        continue;
      }
      const { names, problems } = schemaNames({ file, text: source.text }, (specifier, from) =>
        this.moduleNamed(specifier, from)
      );
      this.names.errors.push(...problems);
      if (names.length === 0) this.names.errors.push(`${file} declares no variable`);
      for (const name of names) this.names.variables.add(name);
    }
  }

  /**
   * @param {string} specifier
   * @param {string} from
   * @returns {{ file: string, text: string } | null}
   */
  moduleNamed(specifier, from) {
    const imported = this.sourceOf(from)
      ?.statements.filter(ts.isImportDeclaration)
      .map((statement) => statement.moduleSpecifier)
      .find((node) => ts.isStringLiteral(node) && node.text === specifier);
    const symbol = imported && this.program.checker.getSymbolAtLocation(imported);
    const source = symbol?.valueDeclaration;
    if (source === undefined || !ts.isSourceFile(source)) return null;
    return { file: this.program.relative(source.fileName), text: source.text };
  }
}

/**
 * @description Reads what the production code declares and uses by name.
 * @param {TreeProgram} program The program over the repository.
 * @returns {DeclaredNames} Each name with its place, and what could not be read.
 */
export function readDeclaredNames(program) {
  return new NameReader(program).read();
}
