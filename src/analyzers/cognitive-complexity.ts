import type { Analyzer, Finding, OxcNode, ParsedFile } from '../types.js';
import { jsxComplexityGate } from '../config.js';
import { childNodes, isNode, isTypeNode, nodeList, walk } from '../walk.js';
import { functionName } from './function-names.js';
import { reactHooks } from './react-hooks.js';

/**
 * Cognitive Complexity — G. Ann Campbell (SonarSource) white paper
 * "Cognitive Complexity: A New Way of Measuring Understandability".
 * Ported from the SPEC, not from eslint-plugin-sonarjs code (LGPL). The plugin
 * is used only as an oracle in cross-check tests.
 *
 * Three rule families (white paper):
 *   B1 structural increment  — control-flow structures score +1
 *   B2 nesting increment     — some of those also add the current nesting depth
 *   B3 nesting level         — structures that raise the depth for their body
 * Note: recursion is intentionally NOT counted, matching eslint-plugin-sonarjs,
 * which is our cross-check oracle.
 */

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** Class and module thresholds were calibrated with nested functions folded in. */
export function computeCognitiveComplexity(fnNode: OxcNode, includeNested = false): number {
  const { logic, jsx } = scoreFunction(fnNode, includeNested);

  return logic + jsx;
}

function scoreFunction(fnNode: OxcNode, includeNested = false) {
  const logic = { value: 0 };
  const jsx = { value: 0 };
  let score = logic;
  let jsxStart: number | undefined;

  // Visit a subtree. `nesting` is the current nesting depth. `logicalParent`
  // is the operator of the enclosing LogicalExpression, if any.
  function visit(node: OxcNode, nesting: number, logicalParent: string | null): void {
    if (isTypeNode(node.type)) return;

    switch (node.type) {
      case 'JSXElement':
      case 'JSXFragment':
        visitJsx(node, nesting);
        break;
      case 'IfStatement':
        visitIf(node, nesting, false);
        break;
      case 'ConditionalExpression':
        visitStructure(node, nesting, ['test'], ['consequent', 'alternate']);
        break;
      case 'SwitchStatement':
        visitStructure(node, nesting, ['discriminant'], ['cases']);
        break;
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
        visitStructure(node, nesting, ['init', 'test', 'update', 'left', 'right'], ['body']);
        break;
      case 'CatchClause':
        visitStructure(node, nesting, [], ['body']);
        break;
      case 'LogicalExpression':
        visitLogical(node, nesting, logicalParent);
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (includeNested) visitAll(childNodes(node), nesting + 1);

        break;
      case 'BreakStatement':
      case 'ContinueStatement':
        score.value += node.label ? 1 : 0; // jump to a label
        break;
      default:
        // Recurse, nesting unchanged.
        visitAll(childNodes(node), nesting);
        break;
    }
  }

  function visitAll(nodes: OxcNode[], nesting: number, logicalParent: string | null = null): void {
    for (const node of nodes) visit(node, nesting, logicalParent);
  }

  /** +1 plus the current depth; the `nested` fields are read one level deeper. */
  function visitStructure(node: OxcNode, nesting: number, flat: string[], nested: string[]): void {
    score.value += 1 + nesting;
    visitAll(fields(node, flat), nesting);
    visitAll(fields(node, nested), nesting + 1);
  }

  function visitJsx(node: OxcNode, nesting: number): void {
    const previous = score;
    const before = jsx.value;
    score = jsx;
    visitAll(childNodes(node), nesting);
    score = previous;

    if (previous !== jsx && jsxStart === undefined && jsx.value > before) jsxStart = node.start;
  }

  function visitLogical(node: OxcNode, nesting: number, logicalParent: string | null): void {
    const op = String(node.operator);

    if (op !== logicalParent) score.value += 1;

    visitAll(fields(node, ['left', 'right']), nesting, op);
  }

  function visitIf(node: OxcNode, nesting: number, isElseIf: boolean): void {
    // `if` gets a nesting penalty; `else if` is a flat +1.
    score.value += isElseIf ? 1 : 1 + nesting;
    visitAll(fields(node, ['test']), nesting);
    visitAll(fields(node, ['consequent']), nesting + 1);
    const alt = node.alternate;

    if (!isNode(alt)) return;

    if (alt.type === 'IfStatement') {
      visitIf(alt, nesting, true); // else if — same base nesting
    } else {
      score.value += 1; // else — flat
      visit(alt, nesting + 1, null);
    }
  }

  // Start inside the function body at nesting 0.
  const body = fnNode.body;

  if (isNode(body)) visitAll(body.type === 'BlockStatement' ? nodeList(body.body) : [body], 0);

  return { logic: logic.value, jsx: jsx.value, jsxStart };
}

/** Child nodes held by the named fields, in the given order. */
function fields(node: OxcNode, keys: string[]): OxcNode[] {
  return keys.flatMap(key => {
    const value = node[key];

    return isNode(value) ? value : nodeList(value);
  });
}

// ── Reportable-function collection ──────────────────────────────────────────

export interface FunctionUnit {
  name: string;
  node: OxcNode;
  line: number;
  /** Combined score for scope-wide structural rules. */
  complexity: number;
  jsxComplexity: number;
  jsxLine?: number;
  owner: FunctionUnit | undefined;
}

/** Give each function its own score and a symbol qualified by its enclosing function. */
export function collectFunctions(file: ParsedFile): FunctionUnit[] {
  const units: FunctionUnit[] = [];
  const classStack: string[] = [];
  const nameCounts = new Map<string, number>();
  const ancestors: OxcNode[] = [];
  const hook = reactHooks(file);
  let owner: FunctionUnit | undefined;

  walk(file.program, {
    enter(node, parent) {
      if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
        classStack.push(isNode(node.id) ? String(node.id.name) : '<anonymous>');
      }

      if (FUNCTIONS.has(node.type) && isNode(node.body)) {
        const localName = functionName({
          node,
          parent,
          grandparent: ancestors.at(-2),
          className: classStack.at(-1),
          hook,
        });

        const base = owner ? `${owner.name}.${localName}` : localName;
        const count = (nameCounts.get(base) ?? 0) + 1;
        nameCounts.set(base, count);
        const { logic, jsx, jsxStart } = scoreFunction(node);
        owner = {
          name: count === 1 ? base : `${base}#${count}`,
          node,
          line: file.lineAt(node.start),
          complexity: logic + jsx,
          jsxComplexity: jsx,
          jsxLine: jsxStart === undefined ? undefined : file.lineAt(jsxStart),
          owner,
        };
        units.push(owner);
      }

      ancestors.push(node);
    },
    leave(node) {
      ancestors.pop();

      if (owner?.node === node) owner = owner.owner;

      if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') classStack.pop();
    },
  });

  return units;
}

export function cognitiveComplexityAnalyzer(): Analyzer {
  return {
    name: 'cognitive-complexity',
    analyzeFile(file, ctx) {
      const gate = ctx.config.cognitiveComplexity;
      const jsxGate = jsxComplexityGate(ctx.config);

      if (!gate.enabled && !jsxGate.enabled) return [];

      const threshold = gate.threshold;
      const findings: Finding[] = [];

      for (const fn of collectFunctions(file)) {
        if (
          gate.enabled &&
          ctx.referenceComplexity &&
          !fn.owner &&
          computeCognitiveComplexity(fn.node, true) > threshold
        ) {
          ctx.referenceComplexity.count++;
        }

        const complexity = fn.complexity - fn.jsxComplexity;

        if (gate.enabled && complexity > threshold) {
          findings.push({
            kind: 'cognitive-complexity',
            file: file.relPath,
            symbol: fn.name,
            line: fn.line,
            severity: 'warn',
            message: `${fn.name} has cognitive complexity ${complexity} (threshold ${threshold})`,
            data: { complexity, threshold },
            preliminary: ctx.config.preliminary,
          });
        }

        if (jsxGate.enabled && fn.jsxComplexity > jsxGate.threshold) {
          findings.push({
            kind: 'jsx-cognitive-complexity',
            file: file.relPath,
            symbol: fn.name,
            line: fn.jsxLine ?? fn.line,
            severity: 'warn',
            message: `${fn.name} has JSX cognitive complexity ${fn.jsxComplexity} (threshold ${jsxGate.threshold})`,
            data: { complexity: fn.jsxComplexity, threshold: jsxGate.threshold },
            preliminary: ctx.config.preliminary,
          });
        }
      }

      return findings;
    },
  };
}
