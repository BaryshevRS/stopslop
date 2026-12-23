import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type {
  AnalyzeContext,
  Analyzer,
  ConfigHint,
  ExtractionSuggestion,
  Finding,
  ParsedFile,
  ProjectContext,
  ProjectMetrics,
  ResolvedConfig,
} from './types.js';
import { applyBaseline, fingerprint } from './baseline.js';
import { discover } from './discover.js';
import { parseFile } from './parse.js';
import { cognitiveComplexityAnalyzer } from './analyzers/cognitive-complexity.js';
import { structureAnalyzer } from './analyzers/detectors.js';
import { godFunctionAnalyzer } from './analyzers/god-function.js';
import { duplicatesAnalyzer } from './analyzers/duplicates.js';
import { deadCodeAnalyzer } from './analyzers/dead-code.js';
import { computeScore, type SlopScore } from './score.js';

export type { Analyzer, ConfigHint, Finding, ResolvedConfig, ParsedFile } from './types.js';
export type { ExtractionGroup, ExtractionLink, ExtractionMember, ExtractionSuggestion } from './types.js';
export { loadConfig, resolveConfig, DEFAULT_CONFIG, type StopSlopConfig } from './config.js';
export { computeScore, levelFor, type SlopScore, type SlopLevel } from './score.js';
export {
  fingerprint,
  readBaseline,
  writeBaseline,
  applyBaseline,
  type BaselineRecord,
} from './baseline.js';

export interface AnalyzeResult {
  root: string;
  fileCount: number;
  /** Physical lines across the analyzed files. */
  loc: number;
  findings: Finding[];
  /** Advisory candidates from static references, independent of the quality gate. */
  extractions: ExtractionSuggestion[];
  slop: SlopScore;
  metrics: Partial<ProjectMetrics>;
  errors: string[];
  /** Non-fatal notes from the Stage-2 engines (skipped checks, and why). */
  notes: string[];
  /** What Knip reports as missing from `stopslop.json#knip`, from this run. */
  configHints: ConfigHint[];
  config: ResolvedConfig;
  elapsedMs: number;
  /**
   * When a baseline is applied, how many findings it suppressed (accepted
   * legacy). `findings` then holds only the new ones. Unset without a baseline.
   * The slop score is always the full, honest state and is never gated.
   */
  baselineSuppressed?: number;
  /** Git revision used as a temporary baseline for this analysis. */
  gitBase?: {
    ref: string;
    commit: string;
    suppressed: number;
  };
}

const execFileAsync = promisify(execFile);

/** File-level (Stage 1) plus project-level (Stage 2: Clone Alert, Knip) analyzers. */
export function defaultAnalyzers(): Analyzer[] {
  return [
    cognitiveComplexityAnalyzer(),
    structureAnalyzer(),
    godFunctionAnalyzer(),
    duplicatesAnalyzer(),
    deadCodeAnalyzer(),
  ];
}

export async function analyze(
  root: string,
  config: ResolvedConfig,
  analyzers: Analyzer[] = defaultAnalyzers(),
): Promise<AnalyzeResult> {
  const start = performance.now();
  // Symlinks are resolved too, not just relative segments. Knip keys its module
  // graph by real paths: run it under a symlinked root — `/tmp` is
  // `/private/tmp` on macOS — and it reaches nothing, calling every file unused
  // and leaving the graph empty.
  const absRoot = realPath(resolve(root));
  const files = discover(absRoot, { ignore: config.ignore });
  const parsed: ParsedFile[] = [];
  const errors: string[] = [];
  const notes: string[] = [];
  const configHints: ConfigHint[] = [];
  const findings: Finding[] = [];
  const extractions: ExtractionSuggestion[] = [];
  const metrics: Partial<ProjectMetrics> = {};
  const referenceComplexity =
    config.duplicates.enabled &&
    config.cognitiveComplexity.enabled &&
    analyzers.some(analyzer => analyzer.name === 'cognitive-complexity')
      ? { count: 0 }
      : undefined;

  const ctx = { config, referenceComplexity, extractions };
  let loc = 0;

  for (const abs of files) {
    const file = readSourceFile(absRoot, abs, errors);

    if (!file) continue;

    parsed.push(file);
    loc += countLines(file.source);
    findings.push(...analyzeSourceFile(file, analyzers, ctx, errors));
  }

  const projectCtx = { root: absRoot, files: parsed, config, notes, configHints, metrics };
  findings.push(...(await analyzeWholeProject(projectCtx, analyzers, errors)));
  sortFindings(findings);

  return {
    root: absRoot,
    fileCount: parsed.length,
    loc,
    findings,
    extractions,
    slop: computeScore({ findings, loc, metrics, config, referenceComplexityCount: referenceComplexity?.count }),
    metrics,
    errors,
    notes,
    configHints,
    config,
    elapsedMs: Math.round(performance.now() - start),
  };
}

/** Read and parse one file; a failure is recorded and the file is left out. */
function readSourceFile(absRoot: string, abs: string, errors: string[]): ParsedFile | undefined {
  let source: string;

  try {
    source = readFileSync(abs, 'utf8');
  } catch (err) {
    errors.push(`read failed: ${abs}: ${(err as Error).message}`);

    return undefined;
  }

  const relPath = relative(absRoot, abs).split(sep).join('/') || basename(abs);
  const result = parseFile(relPath, abs, source);

  if (!result.file) errors.push(...result.errors);

  return result.file ?? undefined;
}

function analyzeSourceFile(file: ParsedFile, analyzers: Analyzer[], ctx: AnalyzeContext, errors: string[]): Finding[] {
  return analyzers.flatMap(analyzer => {
    try {
      return analyzer.analyzeFile?.(file, ctx) ?? [];
    } catch (err) {
      errors.push(`${analyzer.name} failed on ${file.relPath}: ${(err as Error).message}`);

      return [];
    }
  });
}

async function analyzeWholeProject(ctx: ProjectContext, analyzers: Analyzer[], errors: string[]): Promise<Finding[]> {
  const findings: Finding[] = [];

  for (const analyzer of analyzers) {
    try {
      findings.push(...((await analyzer.analyzeProject?.(ctx)) ?? []));
    } catch (err) {
      errors.push(`${analyzer.name} failed: ${(err as Error).message}`);
    }
  }

  return findings;
}

/** Gate the current working tree against findings present at a Git revision. */
export async function analyzeGitBase(
  root: string,
  baseRef: string,
  config: ResolvedConfig,
  analyzers: Analyzer[] = defaultAnalyzers(),
): Promise<AnalyzeResult> {
  const absRoot = realPath(resolve(root));
  const gitCwd = existsSync(absRoot) && !statSync(absRoot).isDirectory() ? dirname(absRoot) : absRoot;
  const repositoryRoot = realPath(
    (await runGit(gitCwd, ['rev-parse', '--show-toplevel'], 'find the Git repository root')).trim(),
  );

  const rootWithinRepository = relative(repositoryRoot, absRoot);
  const commit = (
    await runGit(
      repositoryRoot,
      ['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`],
      `resolve Git base ${JSON.stringify(baseRef)}`,
    )
  ).trim();

  if (!commit) throw new Error(`Failed to resolve Git base ${JSON.stringify(baseRef)}: empty commit`);

  const current = await analyze(absRoot, config, analyzers);
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'stop-slop-git-base-'));
  const worktreeRoot = join(temporaryRoot, 'worktree');
  let worktreeAdded = false;
  let operationFailed = false;

  try {
    await runGit(
      repositoryRoot,
      ['worktree', 'add', '--detach', worktreeRoot, commit],
      `create temporary worktree for ${JSON.stringify(baseRef)}`,
    );
    worktreeAdded = true;

    const baseRoot = resolve(worktreeRoot, rootWithinRepository);
    await linkDependencyContext(repositoryRoot, worktreeRoot);

    if (absRoot !== repositoryRoot) await linkDependencyContext(absRoot, baseRoot);

    const base = await analyze(baseRoot, config, analyzers);

    if (base.errors.length > 0) {
      throw new Error(`Git base analysis failed: ${base.errors.join('; ')}`);
    }

    const accepted = new Set(base.findings.map(fingerprint));
    const { kept, suppressed } = applyBaseline(current.findings, accepted);

    return {
      ...current,
      findings: kept,
      gitBase: { ref: baseRef, commit, suppressed },
    };
  } catch (error) {
    operationFailed = true;

    throw error;
  } finally {
    let cleanupError: unknown;

    try {
      await runGit(repositoryRoot, ['worktree', 'remove', '--force', worktreeRoot], 'remove temporary Git worktree');
    } catch (error) {
      // A failed `worktree add` may or may not have registered the path. If it
      // did complete, cleanup failure is material; otherwise there is nothing
      // registered to remove and the original error is the useful one.
      if (worktreeAdded) cleanupError = error;
    }

    try {
      await rm(temporaryRoot, { recursive: true, force: true });
    } catch (error) {
      cleanupError ??= error;
    }

    // biome-ignore lint/correctness/noUnsafeFinally: preserve the original error when cleanup also fails.
    if (cleanupError && !operationFailed) throw cleanupError;
  }
}

/** Give base analyzers the installed/generated context without copying it. */
async function linkDependencyContext(currentRoot: string, baseRoot: string): Promise<void> {
  for (const name of ['node_modules', '.nuxt', '.astro']) {
    const source = join(currentRoot, name);
    const target = join(baseRoot, name);

    if (existsSync(source) && !existsSync(target)) await symlink(source, target, 'junction');
  }
}

async function runGit(cwd: string, args: string[], action: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], { encoding: 'utf8' });

    return stdout;
  } catch (error) {
    const failure = error as Error & { stderr?: string };
    const detail = failure.stderr?.trim() || failure.message;

    throw new Error(`Failed to ${action}: ${detail}`);
  }
}

/** Physical lines; a trailing newline does not add one. */
function countLines(source: string): number {
  if (source.length === 0) return 0;

  let lines = 1;

  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10 && i !== source.length - 1) lines++;
  }

  return lines;
}

/** Resolved path, or the input when it does not exist — discover reports that. */
function realPath(absPath: string): string {
  try {
    return realpathSync.native(absPath);
  } catch {
    return absPath;
  }
}

const KIND_ORDER: Record<Finding['kind'], number> = {
  'god-module': 0,
  'god-class': 1,
  'god-function': 2,
  'duplicate-code': 3,
  'cognitive-complexity': 4,
  'jsx-cognitive-complexity': 5,
  'import-cycle': 6,
  // Leads the dead-code group: the only one of them that names exactly what to
  // delete, so it should not be buried under a list of plain unused exports.
  'orphan-feature': 7,
  'unused-export': 8,
  'unused-dependency': 9,
  'unused-file': 10,
  'multiple-exported-classes': 11,
};

function sortFindings(findings: Finding[]): void {
  // Group by kind (god signals lead), then by internal severity within the kind.
  findings.sort((a, b) => {
    const k = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];

    if (k !== 0) return k;

    const sev = severityRank(b) - severityRank(a);

    if (sev !== 0) return sev;

    if (a.file !== b.file) return a.file.localeCompare(b.file);

    return a.line - b.line;
  });
}

function severityRank(f: Finding): number {
  if (f.kind === 'cognitive-complexity' || f.kind === 'jsx-cognitive-complexity') {
    return (f.data?.complexity as number) ?? 0;
  }

  // Clones: the bigger the copied span, the worse.
  if (f.kind === 'duplicate-code') return (f.data?.tokenCount as number) ?? 0;

  // god findings: rank by WMC (total complexity) — works for both axes.
  return (f.data?.totalComplexity as number) ?? (f.data?.groupCount as number) ?? 1;
}
