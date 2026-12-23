import type { FunctionUnit } from './cognitive-complexity.js';
import { directDeclarations, patternNames, resolveModuleRefs } from './module-refs.js';
import type { OxcNode } from '../types.js';
import { isNode, nodeList } from '../walk.js';
import type { reactHooks } from './react-hooks.js';

interface ClosureGraph {
  functions: Map<string, FunctionUnit>;
  dependencies: Map<string, Set<string>>;
  ownerRefs: Set<string>;
}

/**
 * Model bindings in the function's shared scope and closures declared or
 * registered directly in its body. A member's deeper callbacks contribute
 * captures to that member. JSX is an entry point to the logic, not a graph hub.
 */
export function extractClosureGraph(
  owner: FunctionUnit,
  children: ReadonlyMap<OxcNode, FunctionUnit>,
  reactHook: ReturnType<typeof reactHooks>,
): ClosureGraph {
  const body = owner.node.body as OxcNode;
  const statements = body.type === 'BlockStatement' ? nodeList(body.body) : [];
  const bindings = ownerBindings(owner.node, statements);
  const members = new ClosureMembers(children, bindings, reactHook);

  for (const statement of statements) members.addStatement(statement);

  return resolveGraph(owner.node, bindings, members);
}

/** Parameters, the function's own name, and everything declared directly in its body. */
function ownerBindings(fn: OxcNode, statements: OxcNode[]): Set<string> {
  const bindings = new Set<string>();

  for (const param of nodeList(fn.params)) patternNames(param, bindings);

  if (isNode(fn.id)) patternNames(fn.id, bindings);

  for (const name of directDeclarations(statements)) bindings.add(name);

  return bindings;
}

class ClosureMembers {
  readonly functions = new Map<string, FunctionUnit>();
  /** State setter → the state it writes. */
  readonly aliases = new Map<string, string>();
  /** `useMemo` callback → the variable holding its result. */
  readonly memoOutputs = new Map<string, string>();
  /** Hook calls that belong to a member rather than to the owner's own code. */
  readonly memberCalls = new Set<OxcNode>();

  constructor(
    private readonly children: ReadonlyMap<OxcNode, FunctionUnit>,
    private readonly bindings: ReadonlySet<string>,
    private readonly reactHook: ReturnType<typeof reactHooks>,
  ) {}

  addStatement(statement: OxcNode): void {
    switch (statement.type) {
      case 'FunctionDeclaration':
        this.register(statement, identifierName(statement.id));
        break;
      case 'VariableDeclaration':
        for (const declaration of nodeList(statement.declarations)) this.addVariable(declaration);

        break;
      case 'ExpressionStatement':
        this.addCall(statement.expression as OxcNode);
        break;
    }
  }

  private register(node: OxcNode | undefined, binding?: string): string | undefined {
    const fn = node && this.children.get(node);

    if (!fn) return undefined;

    const name = binding ?? fn.name;
    this.functions.set(name, fn);

    return name;
  }

  private addVariable({ id, init }: OxcNode): void {
    if (!isNode(init)) return;

    const binding = identifierName(id);
    this.register(init, binding);

    if (init.type !== 'CallExpression') return;

    switch (this.reactHook(init.callee as OxcNode, this.bindings)) {
      case 'useCallback':
        this.addMemoized(init, binding);
        break;
      case 'useMemo': {
        const name = this.addMemoized(init);

        if (name && binding) this.memoOutputs.set(name, binding);

        break;
      }
      case 'useState':
      case 'useReducer':
        this.addStateAlias(id as OxcNode);
        break;
    }
  }

  private addMemoized(call: OxcNode, binding?: string): string | undefined {
    const name = this.register(nodeList(call.arguments)[0], binding);

    if (name) this.memberCalls.add(call);

    return name;
  }

  /** `const [state, setState] = …` — writing through the setter touches the state. */
  private addStateAlias(pattern: OxcNode): void {
    if (pattern.type !== 'ArrayPattern') return;

    const [state, setter] = (pattern.elements as unknown[]).map(identifierName);

    if (state !== undefined && setter !== undefined) this.aliases.set(setter, state);
  }

  /** Callbacks handed to a bare call, such as an effect or a subscription. */
  private addCall(call: OxcNode): void {
    if (call.type !== 'CallExpression') return;

    const args = nodeList(call.arguments);

    for (const arg of args) this.register(arg);

    const hook = this.reactHook(call.callee as OxcNode, this.bindings);
    const isEffect = hook === 'useEffect' || hook === 'useLayoutEffect';

    if (isEffect && args[0] && this.children.has(args[0])) this.memberCalls.add(call);
  }
}

function identifierName(node: unknown): string | undefined {
  return isNode(node) && node.type === 'Identifier' ? String(node.name) : undefined;
}

function resolveGraph(owner: OxcNode, bindings: ReadonlySet<string>, members: ClosureMembers): ClosureGraph {
  const { functions, aliases, memoOutputs, memberCalls } = members;
  const dependencies = new Map<string, Set<string>>();
  const normalize = (refs: ReadonlySet<string>) => new Set([...refs].map(ref => aliases.get(ref) ?? ref));

  for (const binding of bindings) {
    if (!aliases.has(binding)) dependencies.set(binding, new Set());
  }

  for (const [name, member] of functions) {
    const refs = normalize(resolveModuleRefs(member.node, bindings, name, {}));
    const output = memoOutputs.get(name);

    if (output) refs.add(output);

    dependencies.set(name, refs);
  }

  const skip = new Set([...memberCalls, ...[...functions.values()].map(member => member.node)]);

  return { functions, dependencies, ownerRefs: normalize(resolveModuleRefs(owner, bindings, '', { skip })) };
}
