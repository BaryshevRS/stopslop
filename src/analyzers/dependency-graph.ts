import type { extractClosureGraph } from './function-members.js';
import { weightDependencies, type WeightedDependency } from './sarf.js';
import type { CohesionUnit, ExtractionLink as DependencyLink } from '../types.js';
export type { ExtractionLink as DependencyLink } from '../types.js';

export interface DependencyNode {
  id: string;
  name: string;
  kind: 'function' | 'state';
  line: number | null;
}

export interface DependencyGraph {
  nodes: DependencyNode[];
  edges: WeightedDependency[];
  links: DependencyLink[];
  functionCount: number;
  totalComplexity: number;
}

export function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareLink(a: DependencyLink, b: DependencyLink): number {
  return compareId(a.from, b.from) || compareId(a.to, b.to);
}

function asGraph(
  nodes: DependencyNode[],
  refs: ReadonlyMap<string, ReadonlySet<string>>,
  ownerRefs: ReadonlySet<string> | undefined,
  owner: string,
  count: number,
  complexity: number,
): DependencyGraph {
  const links = [...refs].flatMap(([from, targets]) =>
    [...targets].filter(to => to !== from).map(to => ({ from, to })),
  );

  const ids = new Set(nodes.map(({ id }) => id));
  const dependencies = new Map(nodes.map(({ id }) => [id, refs.get(id) ?? new Set<string>()]));
  // The source is intentionally outside the graph and distinct from every local name.
  let ownerId = owner;

  while (ids.has(ownerId) || refs.has(ownerId)) ownerId += '#';

  for (const to of ownerRefs ?? []) links.push({ from: ownerId, to });

  return { nodes, edges: weightDependencies(dependencies), links, functionCount: count, totalComplexity: complexity };
}

export function cohesionDependencyGraph(unit: CohesionUnit): DependencyGraph | undefined {
  const refs = new Map(unit.members.map(member => [member.name, member.refs]));

  if (refs.size !== unit.members.length) return undefined;

  const nodes = unit.members.flatMap(({ name, kind, line }) =>
    kind === 'dependency' ? [] : [{ id: name, name, kind, line }],
  );

  return asGraph(
    nodes,
    refs,
    unit.constructorRefs,
    '<constructor>',
    nodes.filter(node => node.kind === 'function').length,
    unit.members.reduce((sum, member) => sum + member.complexity, 0),
  );
}

export function closureDependencyGraph(
  graph: ReturnType<typeof extractClosureGraph>,
  ownerName: string,
): DependencyGraph {
  const nodes: DependencyNode[] = [...graph.dependencies.keys()].map(id => {
    const fn = graph.functions.get(id);

    return fn
      ? { id, name: fn.name.slice(ownerName.length + 1), kind: 'function', line: fn.line }
      : { id, name: id, kind: 'state', line: null };
  });

  const complexity = [...graph.functions.values()].reduce((total, fn) => total + fn.complexity, 0);

  return asGraph(nodes, graph.dependencies, graph.ownerRefs, '<owner>', graph.functions.size, complexity);
}

export function canonicalGraph(graph: DependencyGraph): DependencyGraph {
  return {
    ...graph,
    nodes: [...graph.nodes].sort((a, b) => compareId(a.id, b.id)),
    edges: [...graph.edges].sort(compareLink),
    links: [...graph.links].sort(compareLink),
  };
}

export function canonicalGroups(groups: string[][]): string[][] {
  return groups.map(group => [...group].sort(compareId)).sort((a, b) => compareId(a[0]!, b[0]!));
}

export interface ExtractionBoundary {
  functions: string[];
  state: string[];
  incoming: DependencyLink[];
  outgoing: DependencyLink[];
  sharedOnly: boolean;
}

export function extractionBoundaries(graph: DependencyGraph, groups: string[][]): ExtractionBoundary[] {
  const functionIds = new Set(graph.nodes.filter(node => node.kind === 'function').map(node => node.id));
  const sourcesByTarget = new Map<string, Set<string>>();

  for (const { from, to } of graph.links) {
    const sources = sourcesByTarget.get(to) ?? new Set<string>();
    sources.add(from);
    sourcesByTarget.set(to, sources);
  }

  return canonicalGroups(groups).flatMap(group => {
    const functions = group.filter(id => functionIds.has(id));

    if (functions.length < 2 || functions.length === functionIds.size) return [];

    const members = new Set(functions);
    const state = graph.nodes
      .flatMap(({ id, kind }) => {
        const sources = sourcesByTarget.get(id);

        return kind === 'state' && sources?.size && [...sources].every(from => members.has(from)) ? [id] : [];
      })
      .sort(compareId);

    const supported =
      state.some(id => sourcesByTarget.get(id)!.size >= 2) ||
      graph.links.some(({ from, to }) => members.has(from) && members.has(to));

    const inside = new Set([...functions, ...state]);
    const incoming = graph.links.filter(({ from, to }) => !inside.has(from) && inside.has(to)).sort(compareLink);
    const outgoing = graph.links.filter(({ from, to }) => inside.has(from) && !inside.has(to)).sort(compareLink);

    return [{ functions, state, incoming, outgoing, sharedOnly: !supported }];
  });
}
