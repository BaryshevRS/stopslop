import { describe, expect, it } from 'vitest';
import { structureComplexityOf } from '../src/analyzers/detectors.js';
import { extractClosureGraph } from '../src/analyzers/function-members.js';
import { collectClosureUnits } from '../src/analyzers/god-function.js';
import { extractClasses } from '../src/analyzers/members.js';
import { reactHooks } from '../src/analyzers/react-hooks.js';
import { weightDependencies } from '../src/analyzers/sarf.js';
import { parseFile } from '../src/parse.js';
import {
  closureDependencyGraph,
  cohesionDependencyGraph,
  extractionBoundaries,
} from '../src/analyzers/dependency-graph.js';

describe('experimental dependency graph', () => {
  it('weights unique directed links and retains isolates in the input', () => {
    const refs = new Map([
      ['a', new Set(['a', 'b', 'state', 'unknown'])],
      ['b', new Set(['a', 'state'])],
      ['state', new Set<string>()],
      ['isolated', new Set<string>()],
    ]);

    expect(weightDependencies(refs)).toEqual([
      { from: 'a', to: 'b', weight: 1 },
      { from: 'a', to: 'state', weight: 0.5 },
      { from: 'b', to: 'a', weight: 1 },
      { from: 'b', to: 'state', weight: 0.5 },
    ]);
  });

  it('reports constructor and injected-field links outside the optimizer', () => {
    const { file } = parseFile(
      'input.ts',
      '/input.ts',
      `
      class Service {
        field = 0;
        constructor(private dep: Dependency) { this.field = 1; }
        a() { return this.b() + this.dep.value; }
        b() { return this.field; }
        unrelated() {}
      }
    `,
    );

    const [regular] = extractClasses(file!, structureComplexityOf);
    const [unit] = extractClasses(file!, structureComplexityOf, { includeConstructorRefs: true });

    expect(regular).not.toHaveProperty('constructorRefs');
    const graph = cohesionDependencyGraph(unit!)!;

    expect(graph.edges).toEqual([
      { from: 'a', to: 'b', weight: 1 },
      { from: 'b', to: 'field', weight: 1 },
    ]);
    expect(extractionBoundaries(graph, [['a', 'b', 'field'], ['unrelated']])).toEqual([
      {
        functions: ['a', 'b'],
        state: [],
        incoming: [],
        outgoing: [
          { from: 'a', to: 'dep' },
          { from: 'b', to: 'field' },
        ],
        sharedOnly: false,
      },
    ]);

    expect(graph.links).toContainEqual({ from: '<constructor>', to: 'field' });
  });

  it('rejects duplicate member names in the experiment', () => {
    const { file } = parseFile('input.ts', '/input.ts', 'class Dup { run() {} static run() {} }');
    const [unit] = extractClasses(file!, structureComplexityOf);

    expect(cohesionDependencyGraph(unit!)).toBeUndefined();
  });

  it('normalizes React setters and keeps state used by the owner at the boundary', () => {
    const { file } = parseFile(
      'input.tsx',
      '/input.tsx',
      `
      import { useState } from 'react';
      function Owner() {
        const [state, setState] = useState(false);
        function a() { setState(true); }
        function b() { return state; }
        function c() {}
        return <button onClick={a}>{String(state)}</button>;
      }
    `,
    );

    const { unit, nested } = collectClosureUnits(file!)[0]!;
    const graph = closureDependencyGraph(extractClosureGraph(unit, nested, reactHooks(file!)), unit.name);

    expect(graph.edges).toEqual([
      { from: 'a', to: 'state', weight: 0.5 },
      { from: 'b', to: 'state', weight: 0.5 },
    ]);
    expect(graph.links).toContainEqual({ from: '<owner>', to: 'state' });
    expect(extractionBoundaries(graph, [['a', 'b', 'state'], ['c']])).toEqual([
      {
        functions: ['a', 'b'],
        state: [],
        incoming: [{ from: '<owner>', to: 'a' }],
        outgoing: [
          { from: 'a', to: 'state' },
          { from: 'b', to: 'state' },
        ],
        sharedOnly: true,
      },
    ]);
  });
});
