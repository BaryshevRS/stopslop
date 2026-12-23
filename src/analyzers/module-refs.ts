import type { OxcNode } from '../types.js';
import { childNodes, exportedDeclaration, isNode, isTypeNode, nodeList, walk } from '../walk.js';

// Lexical reference resolution: which of the given names does a subtree use as
// values, allowing for shadowing. No type checker — scopes are read off the AST.

const FN_TYPES = new Set(['FunctionExpression', 'ArrowFunctionExpression', 'FunctionDeclaration']);

export function isFunctionNode(node: unknown): node is OxcNode {
  return isNode(node) && FN_TYPES.has(node.type);
}

// ── binding-name collection ─────────────────────────────────────────────────

/** Sub-patterns a binding pattern is made of. */
function nestedPatterns(pattern: OxcNode): unknown[] {
  switch (pattern.type) {
    case 'AssignmentPattern':
      return [pattern.left];
    case 'RestElement':
      return [pattern.argument];
    case 'ArrayPattern':
      return nodeList(pattern.elements);
    case 'ObjectPattern':
      return nodeList(pattern.properties).map(p => (p.type === 'RestElement' ? p : p.value));
    case 'TSParameterProperty':
      return [pattern.parameter];
    default:
      return [];
  }
}

export function patternNames(node: OxcNode, out: Set<string>): void {
  if (node.type === 'Identifier') out.add(String(node.name));

  for (const nested of nestedPatterns(node)) if (isNode(nested)) patternNames(nested, out);
}

/** Names declared directly in a scope body (not descending into nested functions). */
export function directDeclarations(statements: OxcNode[]): Set<string> {
  const names = new Set<string>();

  for (const stmt of statements) collectDecl(stmt, names);

  return names;
}

function collectDecl(node: OxcNode, names: Set<string>): void {
  const declaration = exportedDeclaration(node) ?? node;

  switch (declaration.type) {
    case 'VariableDeclaration':
      for (const d of nodeList(declaration.declarations)) if (isNode(d.id)) patternNames(d.id, names);

      break;
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
      if (isNode(declaration.id)) names.add(String(declaration.id.name));

      break;
  }
}

/** `var` bindings are hoisted to the function however deep the statement sits. */
function collectHoistedVars(body: OxcNode, names: Set<string>): void {
  walk(body, {
    enter(node) {
      if (FN_TYPES.has(node.type) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return false;

      if (node.type === 'VariableDeclaration' && node.kind === 'var') collectDecl(node, names);
    },
  });
}

// ── scope walker ────────────────────────────────────────────────────────────

/**
 * Resolution inside a function's shared scope, which also needs hoisted `var`,
 * loop, and switch scopes. `skip` leaves out subtrees; with it, the root's own
 * bindings are the targets rather than shadowing locals.
 */
export interface ClosureScope {
  skip?: ReadonlySet<OxcNode>;
}

/**
 * Identifiers used as values inside `root` that resolve to one of `targets`
 * and are not shadowed by a local binding. `self` (the member's own name) is
 * excluded so recursion isn't a self-edge.
 */
export function resolveModuleRefs(
  root: OxcNode,
  targets: ReadonlySet<string>,
  self: string,
  closure?: ClosureScope,
): Set<string> {
  const resolver = new ReferenceResolver(root, targets, self, closure);
  // walk the member's own subtree; if it's a function, its params are its scope
  resolver.visit(root, null);

  return resolver.refs;
}

class ReferenceResolver {
  readonly refs = new Set<string>();
  private readonly scopes: ReadonlySet<string>[] = [];

  constructor(
    private readonly root: OxcNode,
    private readonly targets: ReadonlySet<string>,
    private readonly self: string,
    private readonly closure: ClosureScope | undefined,
  ) {}

  visit(node: OxcNode, parent: OxcNode | null): void {
    if (isTypeNode(node.type) || this.closure?.skip?.has(node)) return;

    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        this.visitFunction(node);
        break;
      case 'BlockStatement':
        this.visitBlock(node);
        break;
      case 'CatchClause':
        this.visitCatch(node);
        break;
      case 'Identifier':
        this.visitIdentifier(node, parent);
        break;
      default:
        if (this.closure) this.visitInClosure(node);
        else this.visitChildren(node);
    }
  }

  /** Statements whose bindings matter only when resolving a function's shared scope. */
  private visitInClosure(node: OxcNode): void {
    switch (node.type) {
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
        this.visitLoop(node);
        break;
      case 'SwitchStatement':
        this.visitSwitch(node);
        break;
      case 'VariableDeclarator':
        this.visitIfNode(node.init, node);
        break;
      default:
        this.visitChildren(node);
        break;
    }
  }

  private visitChildren(node: OxcNode): void {
    for (const child of childNodes(node)) this.visit(child, node);
  }

  private visitIfNode(value: unknown, parent: OxcNode): void {
    if (isNode(value)) this.visit(value, parent);
  }

  private inScope(names: ReadonlySet<string>, visitBody: () => void): void {
    this.scopes.push(names);
    visitBody();
    this.scopes.pop();
  }

  private visitFunction(fn: OxcNode): void {
    const { body } = fn;

    // When inspecting enclosing code, its own bindings are the targets.
    if (this.closure?.skip && fn === this.root) {
      if (isNode(body) && body.type === 'BlockStatement') this.visitStatements(body);
      else this.visitIfNode(body, fn);

      return;
    }

    this.inScope(this.functionBindings(fn), () => this.visitIfNode(body, fn));
  }

  private functionBindings(fn: OxcNode): Set<string> {
    const names = new Set<string>();

    for (const p of nodeList(fn.params)) patternNames(p, names);

    if (isNode(fn.id)) names.add(String(fn.id.name));

    if (this.closure && isNode(fn.body) && fn.body.type === 'BlockStatement') collectHoistedVars(fn.body, names);

    return names;
  }

  private visitBlock(block: OxcNode): void {
    this.inScope(directDeclarations(nodeList(block.body)), () => this.visitStatements(block));
  }

  private visitStatements(block: OxcNode): void {
    for (const statement of nodeList(block.body)) this.visit(statement, block);
  }

  private visitCatch(clause: OxcNode): void {
    const names = new Set<string>();

    if (isNode(clause.param)) patternNames(clause.param, names);

    this.inScope(names, () => this.visitIfNode(clause.body, clause));
  }

  private visitLoop(loop: OxcNode): void {
    const initializer = loop.init ?? loop.left;

    this.inScope(directDeclarations(nodeList([initializer])), () => this.visitChildren(loop));
  }

  private visitSwitch(node: OxcNode): void {
    this.visitIfNode(node.discriminant, node);
    const cases = nodeList(node.cases);

    this.inScope(directDeclarations(cases.flatMap(clause => nodeList(clause.consequent))), () => {
      for (const clause of cases) this.visit(clause, node);
    });
  }

  private visitIdentifier(id: OxcNode, parent: OxcNode | null): void {
    const name = String(id.name);

    if (name === this.self || !this.targets.has(name)) return;

    if (isValueRef(id, parent) && !this.scopes.some(scope => scope.has(name))) this.refs.add(name);
  }
}

/** Is this Identifier used in value position (vs. a property name / binding / label)? */
function isValueRef(id: OxcNode, parent: OxcNode | null): boolean {
  if (!parent) return true;

  switch (parent.type) {
    case 'MemberExpression':
      // obj.PROP — property is not a variable ref unless computed
      if (parent.property === id && !parent.computed) return false;

      return true;
    case 'Property':
      // { KEY: value } — key not a ref unless computed; shorthand key IS a ref
      if (parent.key === id && !parent.computed && !parent.shorthand) return false;

      return true;
    case 'VariableDeclarator':
      return parent.init === id; // id side is a binding
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
    case 'ClassDeclaration':
    case 'ClassExpression':
      return false; // the id/name slot
    case 'MethodDefinition':
    case 'PropertyDefinition':
      return parent.key !== id || !!parent.computed;
    case 'LabeledStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
      return false;
    case 'ImportSpecifier':
    case 'ImportDefaultSpecifier':
    case 'ImportNamespaceSpecifier':
    case 'ExportSpecifier':
      return false;
    default:
      return true;
  }
}
