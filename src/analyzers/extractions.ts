import {
  canonicalGraph,
  cohesionDependencyGraph,
  extractionBoundaries,
  type DependencyGraph,
} from './dependency-graph.js';
import { clusterWeightedDependencies } from './sarf.js';
import type { CohesionUnit, ExtractionGroup } from '../types.js';

export function suggestStructureExtractions(
  unit: CohesionUnit,
  considerGroups: (count: number) => boolean,
): ExtractionGroup[] {
  const extracted = cohesionDependencyGraph(unit);

  // The optimizer rescans community neighbors after each merge.
  if (!extracted || extracted.nodes.length > 1000 || extracted.edges.length > 10000) return [];

  const graph = canonicalGraph(extracted);
  const groups = clusterWeightedDependencies(
    graph.nodes.map(node => node.id),
    graph.edges,
  );

  const functions = new Set(graph.nodes.filter(node => node.kind === 'function').map(node => node.id));
  const count = groups.filter(group => group.filter(id => functions.has(id)).length >= 2).length;

  return considerGroups(count) ? suggestExtractions(graph, groups) : [];
}

export function suggestExtractions(graph: DependencyGraph, groups: string[][]): ExtractionGroup[] {
  const nodes = new Map(graph.nodes.map(node => [node.id, { id: node.id, name: node.name, line: node.line }]));

  return extractionBoundaries(graph, groups)
    .filter(group => !group.sharedOnly)
    .map(({ functions, state, incoming, outgoing }) => ({
      functions: functions.map(id => nodes.get(id)!).sort((a, b) => a.line! - b.line!),
      state: state.map(id => nodes.get(id)!),
      incoming,
      outgoing,
    }))
    .sort(
      (a, b) =>
        a.incoming.length + a.outgoing.length - b.incoming.length - b.outgoing.length ||
        b.functions.length - a.functions.length ||
        a.functions[0]!.line! - b.functions[0]!.line!,
    );
}
