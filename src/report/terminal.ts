import { relative, sep } from 'node:path';
import pc from 'picocolors';
import { configFilePath } from '../config.js';
import type { AnalyzeResult } from '../index.js';
import type { SlopLevel } from '../score.js';
import type { ExtractionGroup, ExtractionLink, Finding } from '../types.js';

// The compact report previews extraction groups and clone sites.

const KIND_LABEL: Record<Finding['kind'], string> = {
  'god-module': 'god module',
  'god-class': 'god class',
  'god-function': 'god function',
  'cognitive-complexity': 'complex fn',
  'jsx-cognitive-complexity': 'complex JSX render',
  'multiple-exported-classes': 'multi-class file',
  'duplicate-code': 'clone',
  'import-cycle': 'import cycle',
  'unused-export': 'unused export',
  'unused-dependency': 'unused dep',
  'unused-file': 'unused file',
  'orphan-feature': 'orphan feature',
};

const KIND_ORDER = Object.keys(KIND_LABEL) as Finding['kind'][];

/** Findings per kind shown before collapsing into a "+N more" line. */
const MAX_PER_KIND = 12;
const MAX_EXTRACTION_GROUPS = 3;

export function renderTerminal(result: AnalyzeResult, details: boolean): string {
  const lines: string[] = [];
  const { findings } = result;

  lines.push('');
  lines.push(
    pc.bold(pc.cyan('  stopslop')) +
      pc.dim(`  ${result.fileCount} files  ${formatKloc(result.loc)}  ${result.elapsedMs}ms`),
  );
  lines.push('');
  lines.push(renderScore(result));

  if (result.gitBase !== undefined) {
    lines.push(
      '  ' +
        pc.dim(
          `git base: ${result.gitBase.ref} (${result.gitBase.commit.slice(0, 12)}) · ${result.gitBase.suppressed} existing · ${findings.length} new`,
        ),
    );
  } else if (result.baselineSuppressed !== undefined) {
    lines.push('  ' + pc.dim(`baseline: ${result.baselineSuppressed} accepted · ${findings.length} new`));
  }

  lines.push('');

  if (findings.length === 0) {
    const msg =
      result.gitBase !== undefined
        ? `✓ no new slop since ${result.gitBase.ref}`
        : result.baselineSuppressed !== undefined
          ? '✓ no new slop since baseline'
          : '✓ no slop signals';

    lines.push('  ' + pc.green(msg));
    lines.push('');
    lines.push(...renderExtractions(result, details), ...renderFooter(result));

    return lines.join('\n');
  }

  const counts = countByKind(findings);
  const chips = KIND_ORDER.filter(k => counts[k] > 0).map(
    k => `${pc.bold(String(counts[k]))} ${pluralize(KIND_LABEL[k], counts[k])}`,
  );

  lines.push('  ' + chips.join(pc.dim('  ·  ')));
  lines.push('');

  const shown: Record<string, number> = {};

  for (const f of findings) {
    const n = (shown[f.kind] = (shown[f.kind] ?? 0) + 1);

    if (n <= MAX_PER_KIND) lines.push(renderFinding(f, details));
  }

  for (const kind of KIND_ORDER) {
    const hidden = counts[kind] - MAX_PER_KIND;

    if (hidden > 0) {
      lines.push('  ' + pc.dim(`… ${hidden} more ${pluralize(KIND_LABEL[kind], hidden)} (--json for all)`));
    }
  }

  lines.push(...renderExtractions(result, details), ...renderFooter(result));

  return lines.join('\n');
}

function renderExtractions(result: AnalyzeResult, details: boolean): string[] {
  const { extractions } = result;

  if (!extractions.length) return [];

  const lines = ['', '  ' + pc.bold('Extraction suggestions')];

  for (const unit of details ? extractions : extractions.slice(0, MAX_PER_KIND)) {
    const symbol = unit.kind === 'god-module' ? '' : ` · ${unit.symbol}`;
    const groups = details ? unit.groups : unit.groups.slice(0, MAX_EXTRACTION_GROUPS);
    lines.push(
      `  ${unit.file}:${unit.line}${symbol}`,
      ...groups.flatMap(group => renderExtractionGroup(group, details)),
    );
  }

  const truncated =
    extractions.length > MAX_PER_KIND || extractions.some(unit => unit.groups.length > MAX_EXTRACTION_GROUPS);

  if (!details && truncated) lines.push(pc.dim('  Use --details or --json for all extraction groups.'));

  return lines;
}

function renderExtractionGroup(group: ExtractionGroup, details: boolean): string[] {
  const list = (items: string[]) => (details ? items.join(', ') : previewList(items));
  const links = (items: ExtractionLink[]) => items.map(({ from, to }) => `${from} → ${to}`);
  const functions = group.functions.map(({ name, line }) => (line === null ? name : `${name}:${line}`));

  const context: [label: string, items: string[]][] = [
    ['Local state', group.state.map(({ name }) => name)],
    ['Referenced by', links(group.incoming)],
    ['Uses', links(group.outgoing)],
  ];

  return [
    `    Extract together: ${list(functions)}`,
    ...context.filter(([, items]) => items.length).map(([label, items]) => pc.dim(`      ${label}: ${list(items)}`)),
  ];
}

/** The headline: one comparable number, with the densities it came from. */
function renderScore(result: AnalyzeResult): string {
  const { score, level, densities, signalCount, totalSignals, percentile } = result.slop;
  const paint = LEVEL_COLOR[level];
  // A score built from a subset of the signals is not comparable with a full
  // one: the missing weight is renormalized away, which pushes the number UP.
  // Say so, or two runs get compared as if they measured the same thing.
  const partial = signalCount < totalSignals ? pc.yellow(` — ${signalCount}/${totalSignals} signals, see notes`) : '';
  // Context, not another verdict: core signals vs the 41-repo OSS corpus.
  const anchor =
    percentile !== undefined ? pc.dim(`  ·  legacy metrics worse than ${percentile}% of reference repos`) : '';

  const head = `  slop level: ${paint(pc.bold(level))} ${pc.dim(`(${score.toFixed(1)}/100)`)}${anchor}${partial}`;

  const parts: string[] = [];

  if (densities.god !== undefined) parts.push(`god units ${densities.god.toFixed(2)}/KLOC`);

  if (densities.complexity !== undefined) parts.push(`complex fns ${densities.complexity.toFixed(2)}/KLOC`);

  if (densities.duplication !== undefined) parts.push(`duplication ${(densities.duplication * 100).toFixed(1)}%`);

  if (densities.deadCode !== undefined) parts.push(`dead code ${densities.deadCode.toFixed(2)}/KLOC`);

  return parts.length > 0 ? head + '\n  ' + pc.dim(parts.join('  ·  ')) : head;
}

const LEVEL_COLOR: Record<SlopLevel, (s: string) => string> = {
  clean: pc.green,
  low: pc.green,
  moderate: pc.yellow,
  high: pc.red,
  'legacy-grade': pc.red,
};

/**
 * What Knip says is missing from the configuration. This block is the whole
 * setup story: a dead-code run is only as good as its entry points, and Knip
 * is the one that knows which of them came up empty. The last line names the
 * file to edit — the one thing Knip cannot know, and the thing an agent
 * otherwise guesses wrong by writing knip.json, which StopSlop never reads.
 */
function renderConfigHints(result: AnalyzeResult): string[] {
  if (result.configHints.length === 0) return [];

  const lines = ['', '  ' + pc.bold('config hints') + pc.dim('  (from Knip)')];

  for (const hint of result.configHints) {
    const where = hint.workspace && hint.workspace !== hint.identifier ? `  in ${hint.workspace}` : '';
    const size = hint.size === undefined ? '' : `  ·  ${hint.size} files`;
    lines.push(`  ${pc.yellow(hint.identifier)}${pc.dim(where + size)}`);
    lines.push('    ' + pc.dim(hint.message));
  }

  const file = relative(result.root, configFilePath(result.root, result.config)).split(sep).join('/');
  lines.push('  ' + pc.dim(`→ Knip settings live under \`knip\` in ${file} (knip.json is not read)`));
  lines.push('  ' + pc.dim('  reference: https://knip.dev/reference/configuration'));

  return lines;
}

function renderFooter(result: AnalyzeResult): string[] {
  const lines: string[] = [...renderConfigHints(result), ''];

  for (const note of result.notes) lines.push('  ' + pc.dim(note));

  if (result.config.preliminary) {
    lines.push('  ' + pc.yellow('thresholds are preliminary (pre-calibration) — see docs/thresholds.md'));
  }

  if (result.errors.length > 0) {
    lines.push('  ' + pc.dim(`${result.errors.length} file(s) skipped on error`));
  }

  // Attribution is not optional: two of the four checks are other people's engines.
  lines.push('  ' + pc.dim('clones: Clone Alert  ·  dead code and import cycles: Knip'));
  lines.push('');

  return lines;
}

function renderFinding(f: Finding, details: boolean): string {
  const out = [`  ${tagFor(f)} ${f.message}`, `      ${pc.dim(`${f.file}:${f.line}`)}`];

  if (f.kind === 'duplicate-code') out.push(...renderCloneSites(f, details));
  else if (details && (f.kind === 'god-module' || f.kind === 'god-class')) out.push(...renderCohesion(f));

  return out.join('\n');
}

function renderCloneSites(f: Finding, details: boolean): string[] {
  const occurrences = (f.data?.occurrences as CloneOccurrence[]) ?? [];
  // The first occurrence is already on the location line above.
  const rest = occurrences.slice(1);
  const list = details ? rest : rest.slice(0, 3);
  const hidden = rest.length - list.length;
  const sites = list.map(o => `${o.file}:${o.startLine}-${o.endLine}`);

  if (hidden > 0) sites.push(`+${hidden} more`);

  return sites.map(site => '      ' + pc.dim(`also ${site}`));
}

function renderCohesion(f: Finding): string[] {
  const groups = (f.data?.groups as string[][]) ?? [];
  const standalone = (f.data?.standalone as string[]) ?? [];
  const hubs = (f.data?.hubs as string[]) ?? [];
  const out: string[] = [];

  if (hubs.length > 0) {
    out.push('      ' + pc.dim('cohesion held together by: ') + pc.yellow(hubs.join(', ')));
  }

  if (f.data?.axis === 'size' && groups.length < 3) {
    // densely coupled monolith — no clean automatic boundaries
    out.push('      ' + pc.dim('LCOM4 reports low dispersion.'));

    // Only show partial grouping when there is real substructure (2+ groups),
    // not one giant blob.
    if (groups.length >= 2) out.push('      ' + pc.dim('LCOM4 groups:'), ...numberedGroups(groups));

    return out;
  }

  out.push('      ' + pc.dim(`${groups.length} LCOM4 groups:`), ...numberedGroups(groups));

  if (standalone.length > 0) {
    out.push('      ' + pc.dim(`+ ${standalone.length} standalone: `) + pc.dim(previewList(standalone)));
  }

  return out;
}

function numberedGroups(groups: string[][]): string[] {
  return groups.map((names, i) => '        ' + pc.dim(`${i + 1}.`) + ' ' + names.join(', '));
}

interface CloneOccurrence {
  file: string;
  startLine: number;
  endLine: number;
}

function formatKloc(loc: number): string {
  return loc >= 1000 ? `${(loc / 1000).toFixed(1)} KLOC` : `${loc} LOC`;
}

function pluralize(label: string, n: number): string {
  if (n === 1) return label;

  return /(s|x|ch|sh)$/.test(label) ? `${label}es` : `${label}s`;
}

function previewList(names: string[], max = 8): string {
  if (names.length <= max) return names.join(', ');

  return names.slice(0, max).join(', ') + `, …+${names.length - max}`;
}

function tagFor(f: Finding): string {
  const label = ` ${KIND_LABEL[f.kind]} `;

  switch (f.kind) {
    case 'god-module':
    case 'god-class':
    case 'god-function':
      return pc.bgRed(pc.white(pc.bold(label)));
    case 'cognitive-complexity':
    case 'jsx-cognitive-complexity':
    case 'duplicate-code':
    case 'import-cycle':
      return pc.bgYellow(pc.black(label));
    case 'unused-export':
    case 'unused-dependency':
    case 'unused-file':
      return pc.bgMagenta(pc.white(label));
    // The one dead-code finding confident enough to delete on sight.
    case 'orphan-feature':
      return pc.bgRed(pc.white(pc.bold(label)));
    default:
      return pc.bgBlue(pc.white(label));
  }
}

function countByKind(findings: Finding[]): Record<Finding['kind'], number> {
  const counts = Object.fromEntries(KIND_ORDER.map(k => [k, 0])) as Record<Finding['kind'], number>;

  for (const f of findings) counts[f.kind]++;

  return counts;
}
