import { relative, sep } from 'node:path';
import type { File } from 'knip/session';
import type { Finding, OxcNode, ParsedFile } from '../types.js';
import { isStoryPath, isTestPath } from '../discover.js';
import { exportedDeclaration, isNode, nodeList } from '../walk.js';
import { isFunctionNode } from './module-refs.js';

// Orphan features: a callable with a single test as its only consumer in the
// analyzed graph. It may be an unfinished feature that needs wiring into
// production, or unused code to remove along with its test.

export interface OrphanOptions {
  root: string;
  /** Production files stopslop analyzed — tests and stories are not among them. */
  files: ParsedFile[];
  /** Knip's own module graph: who imports each export of this file. */
  describeFile: (absPath: string) => File | undefined;
}

export function findOrphanFeatures(options: OrphanOptions): Finding[] {
  return options.files.flatMap(file => {
    const callables = callableDeclarations(file.program);

    return describedExports(file, options)
      .filter(exported => callables.has(exported.identifier))
      .flatMap(exported => orphanFinding(file, exported, options.root));
  });
}

type DescribedExport = File['exports'][number];

function describedExports(file: ParsedFile, options: OrphanOptions): readonly DescribedExport[] {
  try {
    // Knip stores Windows graph keys as POSIX paths. Its session API accepts
    // absolute paths but does not normalize an already-absolute input.
    return options.describeFile(file.absPath.replaceAll('\\', '/'))?.exports ?? [];
  } catch {
    return []; // a file Knip cannot describe simply yields no candidates
  }
}

function orphanFinding(
  file: ParsedFile,
  { identifier, line, importLocations }: DescribedExport,
  root: string,
): Finding[] {
  const test = onlyConsumer(consumersOf(importLocations, root, file.relPath));

  if (!test || isStoryPath(test) || !isTestPath(test)) return [];

  if (isUsedWithinFile(file.source, identifier)) return [];

  return [
    {
      kind: 'orphan-feature',
      file: file.relPath,
      symbol: identifier,
      line,
      severity: 'warn',
      message: `\`${identifier}\` is only used by the test \`${test}\`; connect it to production code, or remove it and its test if unneeded`,
      data: { test },
    },
  ];
}

/**
 * Exactly one importer is the whole signal. None means ordinary dead code,
 * already reported as `unused-export`. More than one means either a shared
 * test helper (legitimate, if misplaced) or a live production consumer —
 * both must be left alone.
 *
 * Note it is one *test*, not one *paired* test. Requiring `foo.ts` ↔
 * `foo.test.ts` assumes a suite laid out one file per source file; where
 * suites are grouped by area instead — a `spec.test.ts` covering all of
 * `spec/` — every real orphan hides behind a test that is not its pair.
 * Both orphans found while validating this were of exactly that shape,
 * and dropping the requirement added no findings anywhere else.
 */
function onlyConsumer(consumers: string[]): string | undefined {
  return consumers.length === 1 ? consumers[0] : undefined;
}

/**
 * Top-level names bound to something callable: a function, a class, or a const
 * holding a function expression.
 *
 * The signal is about an orphaned *feature* — behaviour the model wrote and
 * never wired in. A plain constant rarely fits that description and often fits a
 * worse one: `export const STYLE = renderPrompt('style.liquid')` is a handle a
 * test uses to reach an asset living outside the module graph, and the asset is
 * very much alive — a Liquid `{% render %}`, a SQL file, a generated schema.
 * Knip cannot see those edges, so about a non-callable export we simply do not
 * know enough to tell anyone to delete it. Both false positives this rule was
 * written for had exactly that shape.
 */
function callableDeclarations(program: OxcNode): Set<string> {
  // `export function f() {}` wraps the declaration; `function f() {}` with a
  // separate `export { f }` does not. Both are the same declaration to us.
  const callables = nodeList(program.body)
    .map(statement => exportedDeclaration(statement) ?? statement)
    .flatMap(node => (node.type === 'VariableDeclaration' ? nodeList(node.declarations) : [node]))
    .filter(isCallable);

  return new Set(callables.flatMap(({ id }) => (isNode(id) && typeof id.name === 'string' ? [id.name] : [])));
}

function isCallable(node: OxcNode): boolean {
  if (node.type === 'VariableDeclarator') return isFunctionNode(node.init);

  return node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration';
}

/** Distinct importing files, relative and POSIX, excluding the file itself. */
function consumersOf(locations: readonly { filePath: string }[], root: string, self: string): string[] {
  const seen = new Set<string>();

  for (const location of locations) {
    const rel = relative(root, location.filePath).split(sep).join('/');

    // An importer outside the analysis root is production code we cannot see;
    // counting it keeps the export off the list, which is the safe direction.
    if (rel !== self) seen.add(rel);
  }

  return [...seen];
}

/**
 * Is the symbol referenced inside its own file, beyond the declaration itself?
 *
 * This is the difference between an orphan and the export-for-testing pattern —
 * a function that production code calls one line down, exported only so the test
 * can reach it. Knip reports both as unused exports; only the first is slop, and
 * deleting the second breaks a working program.
 *
 * Deliberately matched against source text rather than the AST: text catches
 * every AST reference plus type positions and comments, so it over-reports usage.
 * Every extra match costs us a finding and never costs the user working code —
 * the right direction for a finding that says "delete this".
 */
function isUsedWithinFile(source: string, identifier: string): boolean {
  const pattern = new RegExp(`(?<![\\w$])${identifier.replace(/\$/g, '\\$')}(?![\\w$])`, 'g');
  let matches = 0;

  while (pattern.exec(source) !== null) {
    if (++matches > 1) return true; // the declaration is the first match
  }

  return false;
}
