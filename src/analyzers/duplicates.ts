import { createHash } from 'node:crypto';
import type { Analyzer, Finding, ProjectContext } from '../types.js';

// Copy-paste detection. The engine is Clone Alert (PMD CPD-compatible); we only
// feed it the files discover() already filtered (no tests, no generated, no
// bundles) and translate its matches into findings.
//
// The engine is loaded lazily: the core must build and run without it.

interface CloneLocation {
  path: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

type Cpd = import('clone-alert').Cpd;
type Match = ReturnType<Cpd['run']>[number];

export function duplicatesAnalyzer(): Analyzer {
  return {
    name: 'duplicates',
    async analyzeProject(ctx: ProjectContext): Promise<Finding[]> {
      const gate = ctx.config.duplicates;

      if (!gate.enabled || ctx.files.length === 0) return [];

      const cpd = await createEngine(ctx);

      if (!cpd) return [];

      for (const file of ctx.files) cpd.addSource(file.relPath, file.source);

      const clones = cpd
        .run()
        .map(match => ({ match, locations: locationsOf(cpd, match) }))
        // A clone packed into a couple of dense lines is not a refactor target,
        // however many tokens it holds. Judge by the tightest occurrence.
        .filter(({ locations }) => Math.min(...locations.map(lineSpan)) >= gate.minLines);

      const totalLines = cpd.totalLines();
      const duplicatedLines = countCoveredLines(clones.flatMap(({ locations }) => locations));
      ctx.metrics.duplicationRatio = totalLines > 0 ? duplicatedLines / totalLines : 0;

      return clones.map(({ match, locations }) => cloneFinding(cpd, match, locations));
    },
  };
}

async function createEngine({ config, notes }: ProjectContext): Promise<Cpd | undefined> {
  const { minTokens, ignoreIdentifiers, ignoreLiterals } = config.duplicates;
  let engine: typeof import('clone-alert');

  try {
    engine = await import('clone-alert');
  } catch (err) {
    notes.push(`duplicates: clone-alert unavailable (${(err as Error).message})`);

    return undefined;
  }

  return new engine.Cpd({ minTileSize: minTokens, ignoreIdentifiers, ignoreLiterals });
}

function locationsOf(cpd: Cpd, match: Match): CloneLocation[] {
  return match.marks.map(mark => cpd.locationForMark(mark, match.tokenCount) as CloneLocation);
}

function lineSpan({ startLine, endLine }: CloneLocation): number {
  return endLine - startLine + 1;
}

/**
 * Lines covered by at least one clone — overlapping clones in the same file
 * must not be counted twice in the duplication ratio.
 */
function countCoveredLines(locations: CloneLocation[]): number {
  const covered = new Map<string, Set<number>>();

  for (const { path, startLine, endLine } of locations) {
    const lines = covered.get(path) ?? new Set<number>();
    covered.set(path, lines);

    for (let line = startLine; line <= endLine; line++) lines.add(line);
  }

  return [...covered.values()].reduce((sum, lines) => sum + lines.size, 0);
}

function cloneFinding(cpd: Cpd, match: Match, locations: CloneLocation[]): Finding {
  const first = locations[0]!;
  const lineCount = lineSpan(first);

  return {
    kind: 'duplicate-code',
    file: first.path,
    // Content fingerprint, not a line range: the identity survives the
    // clone moving within the file (Stage-3 baseline depends on this).
    symbol: `clone:${fingerprint(cpd.spanImages(match))}`,
    line: first.startLine,
    severity: 'warn',
    message: `${lineCount} duplicated lines (${match.tokenCount} tokens) in ${locations.length} places`,
    data: {
      tokenCount: match.tokenCount,
      lines: lineCount,
      occurrences: locations.map(l => ({ file: l.path, startLine: l.startLine, endLine: l.endLine })),
    },
  };
}

/** Stable id for a clone: a hash of its normalized token images. */
function fingerprint(images: string[]): string {
  return createHash('sha1').update(images.join('\u0000')).digest('hex').slice(0, 10);
}
