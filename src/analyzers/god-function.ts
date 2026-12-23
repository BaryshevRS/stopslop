import { collectFunctions, type FunctionUnit } from './cognitive-complexity.js';
import { closureDependencyGraph } from './dependency-graph.js';
import { suggestExtractions } from './extractions.js';
import { extractClosureGraph } from './function-members.js';
import { reactHooks } from './react-hooks.js';
import { clusterDependencies } from './sarf.js';
import { DEFAULT_GOD_FUNCTION } from '../config.js';
import type { AnalyzeContext, Analyzer, Finding, GodFunctionGate, OxcNode, ParsedFile } from '../types.js';

export interface FunctionGroup {
  functions: { name: string; line: number }[];
  state: string[];
  externalDependencies: string[];
}

type ClosureGraph = ReturnType<typeof extractClosureGraph>;

/** State shared with the owner, plus every binding on a link that crosses the group boundary. */
function externalDependencies({ functions, dependencies, ownerRefs }: ClosureGraph, members: Set<string>): string[] {
  const external = new Set([...members].filter(name => !functions.has(name) && ownerRefs.has(name)));

  for (const [name, refs] of dependencies) {
    const inside = members.has(name);
    const crossing = [...refs].filter(ref => members.has(ref) !== inside && (inside || !functions.has(ref)));

    for (const ref of crossing) external.add(ref);
  }

  return [...external].sort();
}

function functionGroup(graph: ClosureGraph, owner: FunctionUnit, cluster: string[]): FunctionGroup {
  return {
    functions: cluster
      .flatMap(name => graph.functions.get(name) ?? [])
      .sort((a, b) => a.node.start - b.node.start)
      .map(({ name, line }) => ({ name: name.slice(owner.name.length + 1), line })),
    state: cluster.filter(name => !graph.functions.has(name)).sort(),
    externalDependencies: externalDependencies(graph, new Set(cluster)),
  };
}

function functionGroups(graph: ClosureGraph, owner: FunctionUnit, clusters: string[][]): FunctionGroup[] {
  return clusters
    .map(cluster => functionGroup(graph, owner, cluster))
    .filter(group => group.functions.length >= 2)
    .sort((a, b) => b.functions.length - a.functions.length || a.functions[0]!.line - b.functions[0]!.line);
}

export function collectClosureUnits(file: ParsedFile) {
  const units = collectFunctions(file);
  const children = new Map<FunctionUnit, Map<OxcNode, FunctionUnit>>();
  const nestedScores = new Map<FunctionUnit, number>();

  for (let index = units.length - 1; index >= 0; index--) {
    const unit = units[index]!;

    if (!unit.owner) continue;

    let siblings = children.get(unit.owner);

    if (!siblings) children.set(unit.owner, (siblings = new Map()));

    siblings.set(unit.node, unit);
    const total = unit.complexity + (nestedScores.get(unit) ?? 0);
    nestedScores.set(unit.owner, (nestedScores.get(unit.owner) ?? 0) + total);
  }

  return units.flatMap(unit => {
    const nested = children.get(unit);

    return nested && nested.size >= 2 ? [{ unit, nested, nestedComplexity: nestedScores.get(unit) ?? 0 }] : [];
  });
}

export function closureAxes(members: number, groups: number, gate: GodFunctionGate) {
  return {
    size: members >= gate.sizeMembers,
    dispersion: members >= gate.minMembers && groups >= gate.minClusters,
  };
}

type ClosureUnit = ReturnType<typeof collectClosureUnits>[number];

function closureFinding(
  file: ParsedFile,
  { unit, nested, nestedComplexity }: ClosureUnit,
  hook: ReturnType<typeof reactHooks>,
  { config, extractions }: AnalyzeContext,
): Finding | undefined {
  const gate = config.godFunction ?? DEFAULT_GOD_FUNCTION;
  const minEligibleMembers = Math.min(gate.sizeMembers, gate.minMembers);

  if (nested.size < minEligibleMembers) return undefined;

  const graph = extractClosureGraph(unit, nested, hook);
  const members = graph.functions.size;

  if (members < minEligibleMembers) return undefined;

  const clusters = clusterDependencies(graph.dependencies);
  const groups = functionGroups(graph, unit, clusters);
  const { dispersion, size } = closureAxes(members, groups.length, gate);

  if (!dispersion && !size) return undefined;

  const location = { kind: 'god-function', file: file.relPath, symbol: unit.name, line: unit.line } as const;
  const candidates = extractions ? suggestExtractions(closureDependencyGraph(graph, unit.name), clusters) : [];

  if (candidates.length) extractions?.push({ ...location, groups: candidates });

  return {
    ...location,
    severity: 'warn',
    message: dispersion
      ? `${unit.name} has ${members} local functions across ${groups.length} dependency groups`
      : `${unit.name} has ${members} local functions in one scope`,
    data: {
      axis: dispersion ? 'dispersion' : 'size',
      members,
      groups,
      groupCount: groups.length,
      nestedComplexity,
      totalComplexity: unit.complexity + nestedComplexity,
    },
  };
}

export function godFunctionAnalyzer(): Analyzer {
  return {
    name: 'god-function',
    analyzeFile(file, ctx) {
      const gate = ctx.config.godFunction ?? DEFAULT_GOD_FUNCTION;

      if (!gate.enabled) return [];

      const hook = reactHooks(file);

      return collectClosureUnits(file).flatMap(unit => closureFinding(file, unit, hook, ctx) ?? []);
    },
  };
}
