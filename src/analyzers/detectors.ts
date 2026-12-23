import type {
  AnalyzeContext,
  Analyzer,
  CohesionUnit,
  Finding,
  GodGate,
  OxcNode,
  ParsedFile,
  ResolvedConfig,
} from '../types.js';
import { computeCognitiveComplexity } from './cognitive-complexity.js';
import { extractClasses, extractModule } from './members.js';
import { computeCohesion } from './cohesion.js';
import { suggestStructureExtractions } from './extractions.js';

// God Module / God Class detectors. Same cohesion engine, different extraction.
// Gate = "enough members AND several independent clusters AND high total
// complexity". We take the IDEA of a combined detection strategy from Marinescu
// (ICSM 2004); the calibrated constants are ours.

export const structureComplexityOf = (n: OxcNode): number => computeCognitiveComplexity(n, true);

export function functionCount(unit: CohesionUnit): number {
  return unit.members.filter(m => m.kind === 'function').length;
}

export function totalComplexity(unit: CohesionUnit): number {
  return unit.members.reduce((sum, m) => sum + m.complexity, 0);
}

/**
 * Split clusters into substantive responsibility groups (≥2 members — real
 * refactor boundaries) and loose standalone methods. A facade/adapter has a few
 * groups plus many delegating singletons; without this split, LCOM4 reports
 * "split into 31 groups" (26 of them singletons), which is noise.
 */
function splitClusters(unit: CohesionUnit): { groups: string[][]; standalone: string[] } {
  const groups: string[][] = [];
  const standalone: string[] = [];

  for (const c of unit.clusters) {
    if (c.length >= 2) groups.push(c);
    else if (c[0]) standalone.push(c[0]);
  }

  return { groups, standalone };
}

type GodAxis = 'dispersion' | 'size' | null;

/**
 * Two-axis god detection (OR):
 *  - dispersion: several unrelated responsibility groups → clean split boundaries;
 *  - size (WMC): a monolith too large to be one unit, even if fully connected —
 *    the case an agent produces when "everything is honestly connected" but the
 *    class is 2k lines. Cohesion can't (and shouldn't) split a genuinely
 *    connected class, so bulk is a separate axis.
 * Returns which axis fired (dispersion wins if both).
 */
export function structureAxes(members: number, total: number, groups: number, gate: GodGate) {
  return {
    dispersion: members >= gate.minMembers && groups >= gate.minClusters && total >= gate.minComplexity,
    size: members >= gate.sizeMembers && total >= gate.sizeComplexity,
  };
}

function godAxis(unit: CohesionUnit, gate: GodGate): GodAxis {
  const { groups } = splitClusters(unit);
  const { dispersion, size } = structureAxes(functionCount(unit), totalComplexity(unit), groups.length, gate);

  return dispersion ? 'dispersion' : size ? 'size' : null;
}

function addExtractions(unit: CohesionUnit, gate: GodGate, axis: GodAxis, extractions: AnalyzeContext['extractions']) {
  if (!extractions) return;

  const members = functionCount(unit);
  const complexity = totalComplexity(unit);
  const potential = structureAxes(members, complexity, gate.minClusters, gate);

  if (members < 3 || (!axis && !potential.dispersion && !potential.size)) return;

  const groups = suggestStructureExtractions(unit, count => {
    const weighted = structureAxes(members, complexity, count, gate);

    return axis !== null || weighted.dispersion || weighted.size;
  });

  if (groups.length) {
    extractions.push({
      kind: unit.kind === 'class' ? 'god-class' : 'god-module',
      file: unit.file,
      symbol: unit.kind === 'class' ? unit.name : '<module>',
      line: unit.line,
      groups,
    });
  }
}

function cohesionData(unit: CohesionUnit, axis: GodAxis): Record<string, unknown> {
  const { groups, standalone } = splitClusters(unit);

  return {
    axis,
    members: functionCount(unit),
    groups,
    groupCount: groups.length,
    standalone,
    standaloneCount: standalone.length,
    clusterCount: unit.clusters.length,
    hubs: unit.hubs,
    totalComplexity: totalComplexity(unit), // WMC
  };
}

export function isBarrelFile(file: ParsedFile): boolean {
  // A barrel is (almost) only re-exports: `export ... from '...'`.
  const body = (file.program.body as OxcNode[]) ?? [];
  let reexports = 0;
  let other = 0;

  for (const node of body) {
    if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) {
      reexports++;
    } else if (node.type === 'ImportDeclaration') {
      // ignore
    } else {
      other++;
    }
  }

  return reexports > 0 && other === 0;
}

function countExportedClasses(file: ParsedFile): { count: number; firstLine: number; names: string[] } {
  const body = (file.program.body as OxcNode[]) ?? [];
  const names: string[] = [];
  let firstLine = 1;

  for (const node of body) {
    let decl: OxcNode | null = null;

    if (node.type === 'ExportNamedDeclaration' && node.declaration) decl = node.declaration as OxcNode;
    else if (node.type === 'ExportDefaultDeclaration' && node.declaration) decl = node.declaration as OxcNode;

    if (decl && (decl.type === 'ClassDeclaration' || decl.type === 'ClassExpression')) {
      const id = decl.id as OxcNode | undefined;
      names.push(id ? String(id.name) : '<anonymous>');

      if (names.length === 1) firstLine = file.lineAt(node.start);
    }
  }

  return { count: names.length, firstLine, names };
}

function detectGodModule(file: ParsedFile, { config, extractions }: AnalyzeContext): Finding | null {
  const unit = extractModule(file, structureComplexityOf);
  const cohesion = computeCohesion(unit.members, config.hubFanInRatio);
  unit.clusters = cohesion.clusters;
  unit.hubs = cohesion.hubs;
  const axis = godAxis(unit, config.godModule);
  addExtractions(unit, config.godModule, axis, extractions);

  if (!axis) return null;

  const { groups } = splitClusters(unit);
  const n = functionCount(unit);
  const message =
    axis === 'dispersion'
      ? `Module has ${n} top-level definitions across ${groups.length} unrelated responsibility groups`
      : `Module has ${n} top-level definitions (total complexity ${totalComplexity(unit)}) — too much in one file`;

  return {
    kind: 'god-module',
    file: file.relPath,
    symbol: '<module>',
    line: 1,
    severity: 'warn',
    message,
    data: cohesionData(unit, axis),
    preliminary: config.preliminary,
  };
}

function detectGodClasses(file: ParsedFile, { config, extractions }: AnalyzeContext): Finding[] {
  const findings: Finding[] = [];

  for (const unit of extractClasses(file, structureComplexityOf, { includeConstructorRefs: !!extractions })) {
    const cohesion = computeCohesion(unit.members, config.hubFanInRatio);
    unit.clusters = cohesion.clusters;
    unit.hubs = cohesion.hubs;
    const axis = godAxis(unit, config.godClass);
    addExtractions(unit, config.godClass, axis, extractions);

    if (!axis) continue;

    const { groups, standalone } = splitClusters(unit);
    const n = functionCount(unit);
    let message: string;

    if (axis === 'dispersion') {
      const tail = standalone.length > 0 ? ` (+${standalone.length} standalone)` : '';
      message = `Class ${unit.name}: ${n} methods across ${groups.length} unrelated responsibility groups${tail}`;
    } else {
      // size axis: densely connected but far too large (WMC)
      message = `Class ${unit.name}: ${n} methods, total complexity ${totalComplexity(unit)} — a single unit doing far too much`;
    }

    findings.push({
      kind: 'god-class',
      file: file.relPath,
      symbol: unit.name,
      line: unit.line,
      severity: 'warn',
      message,
      data: cohesionData(unit, axis),
      preliminary: config.preliminary,
    });
  }

  return findings;
}

function detectMultipleExportedClasses(file: ParsedFile, config: ResolvedConfig): Finding | null {
  const exported = countExportedClasses(file);

  if (exported.count <= config.multipleExportedClasses.maxPerFile) return null;

  return {
    kind: 'multiple-exported-classes',
    file: file.relPath,
    symbol: exported.names.join(','),
    line: exported.firstLine,
    severity: 'info',
    message: `${exported.count} exported classes in one file: ${exported.names.join(', ')}`,
    data: { classes: exported.names },
    preliminary: config.preliminary,
  };
}

function analyzeFile(file: ParsedFile, ctx: AnalyzeContext): Finding[] {
  if (isBarrelFile(file)) return [];

  const { config } = ctx;
  const findings: Finding[] = [];

  if (config.godModule.enabled) {
    const f = detectGodModule(file, ctx);

    if (f) findings.push(f);
  }

  if (config.godClass.enabled) {
    findings.push(...detectGodClasses(file, ctx));
  }

  if (config.multipleExportedClasses.enabled) {
    const f = detectMultipleExportedClasses(file, config);

    if (f) findings.push(f);
  }

  return findings;
}

export function structureAnalyzer(): Analyzer {
  return {
    name: 'structure',
    analyzeFile,
  };
}
