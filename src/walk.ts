import type { OxcNode } from './types.js';

/**
 * TypeScript type-only subtrees. We never descend into these: a shared
 * `Config` type annotation must not create cohesion edges, and type nodes
 * carry no runtime complexity.
 */
export const TYPE_NODE_PREFIX = 'TS';

const TYPE_NODES_TO_KEEP = new Set([
  // TS nodes that DO carry runtime members/values — do not skip these.
  'TSParameterProperty', // constructor DI params become class fields
  'TSEnumDeclaration',
  'TSEnumMember',
  'TSModuleDeclaration', // namespace with runtime body
  'TSModuleBlock',
  'TSNonNullExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSInstantiationExpression',
]);

/** True if a node is a type-only subtree we should not walk into. */
export function isTypeNode(type: string): boolean {
  return type.startsWith(TYPE_NODE_PREFIX) && !TYPE_NODES_TO_KEEP.has(type);
}

export function isNode(value: unknown): value is OxcNode {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

/** The AST nodes in an array-valued field; empty when the field holds no array. */
export function nodeList(value: unknown): OxcNode[] {
  return Array.isArray(value) ? value.filter(isNode) : [];
}

/** Direct child nodes in source-field order. */
export function childNodes(node: OxcNode): OxcNode[] {
  const out: OxcNode[] = [];

  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end') continue;

    const value = node[key];

    if (Array.isArray(value)) out.push(...nodeList(value));
    else if (isNode(value)) out.push(value);
  }

  return out;
}

/** The declaration wrapped by `export …` or `export default …`, if there is one. */
export function exportedDeclaration(node: OxcNode): OxcNode | undefined {
  if (node.type !== 'ExportNamedDeclaration' && node.type !== 'ExportDefaultDeclaration') return undefined;

  return isNode(node.declaration) ? node.declaration : undefined;
}

export interface Visitor {
  /** Return `false` to skip this node's children. */
  enter?(node: OxcNode, parent: OxcNode | null): boolean | void;
  leave?(node: OxcNode, parent: OxcNode | null): void;
}

/**
 * Depth-first AST walk. Skips type-only subtrees automatically. `enter`
 * returning `false` prunes children (used to hand control to sub-walkers).
 */
export function walk(root: OxcNode, visitor: Visitor): void {
  function visit(node: OxcNode, parent: OxcNode | null): void {
    if (isTypeNode(node.type)) return;

    if (visitor.enter?.(node, parent) !== false) {
      for (const child of childNodes(node)) visit(child, node);
    }

    visitor.leave?.(node, parent);
  }

  visit(root, null);
}
