import type { OxcNode } from '../types.js';
import { isNode, nodeList } from '../walk.js';
import type { reactHooks } from './react-hooks.js';

// Names for reported functions. They are the finding identity in baselines, so
// a change here makes accepted findings look new.

const ANONYMOUS = '<anonymous>';

/** Where a function sits, as far as naming it is concerned. */
interface FunctionSite {
  node: OxcNode;
  parent: OxcNode | null;
  grandparent: OxcNode | undefined;
  /** Innermost enclosing class. */
  className: string | undefined;
  hook: ReturnType<typeof reactHooks>;
}

export function functionName(site: FunctionSite): string {
  return declaredName(site) || contextualName(site);
}

function keyName(key: unknown): string {
  return isNode(key) ? String(key.name ?? key.value ?? '') : '';
}

/** The name given by the declaration, variable, class member, or property; '' without one. */
function declaredName({ node, parent, className }: FunctionSite): string {
  if (node.type === 'FunctionDeclaration') return isNode(node.id) ? String(node.id.name) : '';

  switch (parent?.type) {
    case 'VariableDeclarator':
      return isNode(parent.id) ? String(parent.id.name ?? '') : '';
    case 'MethodDefinition':
    case 'PropertyDefinition':
      return className ? `${className}.${keyName(parent.key)}` : keyName(parent.key);
    case 'Property':
      return keyName(parent.key);
    default:
      return '';
  }
}

function contextualName(site: FunctionSite): string {
  const { node, parent, grandparent } = site;

  if (isNode(node.id) && typeof node.id.name === 'string') return node.id.name;

  switch (parent?.type) {
    case 'ExportDefaultDeclaration':
      return 'default';
    case 'JSXExpressionContainer':
      return attributeCallbackName(grandparent);
    case 'CallExpression':
    case 'NewExpression':
      return argumentName(site, parent);
    default:
      return ANONYMOUS;
  }
}

function attributeCallbackName(attribute: OxcNode | undefined): string {
  if (attribute?.type !== 'JSXAttribute' || !isNode(attribute.name)) return ANONYMOUS;

  return attribute.name.type === 'JSXIdentifier' ? `${attribute.name.name} callback` : ANONYMOUS;
}

/** A function passed to a call: the memoized variable, or `callee("label") callback`. */
function argumentName(site: FunctionSite, call: OxcNode): string {
  const name = calleeName(call.callee);

  if (name === undefined) return ANONYMOUS;

  const [firstArg] = nodeList(call.arguments);
  const memoized = firstArg === site.node ? memoizedName(site, call.callee as OxcNode) : undefined;

  if (memoized !== undefined) return memoized;

  const labelled = firstArg?.type === 'Literal' && typeof firstArg.value === 'string';

  return labelled ? `${name}(${JSON.stringify(firstArg.value)}) callback` : `${name} callback`;
}

function calleeName(callee: unknown): string | undefined {
  if (!isNode(callee)) return undefined;

  const target = callee.type === 'MemberExpression' ? callee.property : callee;

  if (!isNode(target)) return undefined;

  const name = target.name ?? target.value;

  return typeof name === 'string' ? name : undefined;
}

/** `const save = useCallback(() => …)` names the callback `save`. */
function memoizedName({ grandparent, hook }: FunctionSite, callee: OxcNode): string | undefined {
  const wrapper = hook(callee);

  if (wrapper !== 'useCallback' && wrapper !== 'useMemo') return undefined;

  if (grandparent?.type !== 'VariableDeclarator' || !isNode(grandparent.id)) return undefined;

  return grandparent.id.type === 'Identifier' ? String(grandparent.id.name) : undefined;
}
