#!/usr/bin/env node
import { analyze, analyzeGitBase } from './index.js';
import { loadConfig } from './config.js';
import { renderTerminal } from './report/terminal.js';
import { toJson } from './report/json.js';
import { toSarif } from './report/sarif.js';
import { toBadge } from './report/badge.js';
import { applyBaseline, readBaseline, writeBaseline } from './baseline.js';
import { assertAnalysisComplete } from './analysis-completeness.js';

type Format = 'text' | 'json' | 'sarif' | 'shields';

interface Args {
  path: string;
  format: Format;
  details: boolean;
  fast: boolean;
  config?: string;
  base?: string;
  baseline?: string;
  updateBaseline: boolean;
  help: boolean;
}

/** Options that stand alone. */
const FLAGS = new Map<string, (args: Args) => void>([
  ['--json', args => void (args.format = 'json')],
  ['--details', args => void (args.details = true)],
  ['-d', args => void (args.details = true)],
  ['--fast', args => void (args.fast = true)],
  ['--help', args => void (args.help = true)],
  ['-h', args => void (args.help = true)],
  ['--update-baseline', args => void (args.updateBaseline = true)],
]);

/** Options that take a value, written as `--name value` or `--name=value`. */
const VALUE_OPTIONS = new Map<string, (args: Args, value: string) => void>([
  ['--format', (args, value) => void (args.format = parseFormat(value))],
  ['--config', (args, value) => void (args.config = value)],
  ['--base', (args, value) => void (args.base = value)],
  ['--baseline', (args, value) => void (args.baseline = value)],
]);

function parseArgs(argv: string[]): Args {
  const args: Args = { path: '.', format: 'text', details: false, fast: false, updateBaseline: false, help: false };
  const positional: string[] = [];
  const queue = [...argv];

  for (let arg = queue.shift(); arg !== undefined; arg = queue.shift()) {
    const [name, inlineValue] = splitOption(arg);
    const setFlag = FLAGS.get(arg);
    const setValue = VALUE_OPTIONS.get(name);

    if (setFlag) setFlag(args);
    else if (setValue) setValue(args, optionValue(name, inlineValue ?? queue.shift()));
    else if (arg.startsWith('-')) throw new Error(`unknown option '${arg}'`);
    else positional.push(arg);
  }

  if (positional.length > 1) throw new Error('expected at most one path');

  if (positional[0]) args.path = positional[0];

  return args;
}

function splitOption(arg: string): [name: string, value?: string] {
  const equals = arg.indexOf('=');

  return equals < 0 ? [arg] : [arg.slice(0, equals), arg.slice(equals + 1)];
}

function optionValue(option: string, raw: string | undefined): string {
  if (!raw || raw.startsWith('-')) throw new Error(`${option} requires a value`);

  return raw;
}

function parseFormat(raw: string | undefined): Format {
  if (raw === 'text' || raw === 'json' || raw === 'sarif' || raw === 'shields') return raw;

  throw new Error(`unknown --format '${raw ?? ''}' (expected text, json, sarif, or shields)`);
}

const HELP = `stopslop — find AI-agent slop that linters miss

Usage:
  stopslop [path]            analyze a directory or file (default: .)

Options:
  --format <fmt>             text (default) · json · sarif · shields (badge JSON)
  --json                     alias for --format json
  --details, -d              show cluster composition, hubs, all clone sites
  --fast                     AST checks only: skip clones, dead code and import cycles
  --config <file>            path to a stopslop.json config
  --base <ref>               gate only on findings absent from this Git revision
  --baseline <file>          gate only on findings not in this baseline file
  --update-baseline          write the current findings to --baseline and exit 0
  --help, -h                 show this help

Checks: complexity, god units (own) · clones (Clone Alert) · dead code and import cycles (Knip)
Exit codes: 0 clean · 1 findings · 2 error

Baseline: adopt an existing repo's findings, then fail only on new ones.
  --base is mutually exclusive with --baseline and --update-baseline.
  stopslop . --base main                                            # gate vs Git
  stopslop . --baseline .stopslop-baseline.json --update-baseline   # record
  stopslop . --baseline .stopslop-baseline.json                     # gate on new`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    process.stdout.write(HELP + '\n');

    return;
  }

  try {
    validateArgs(args);
    const config = loadConfig(args.path, args.config);

    if (args.fast) {
      config.duplicates.enabled = false;
      config.deadCode.enabled = false;
    }

    const result = args.base ? await analyzeGitBase(args.path, args.base, config) : await analyze(args.path, config);
    assertAnalysisComplete(result);

    // Record mode: write today's findings and leave. Independent of --format.
    if (args.updateBaseline) {
      writeBaseline(args.baseline!, result.findings);
      process.stderr.write(
        `stopslop: baseline written to ${args.baseline} (${result.findings.length} findings accepted)\n`,
      );

      return;
    }

    // Gate mode: report and exit on findings NOT in the baseline. The score
    // stays the full state; findings represent the current gate state.
    let reported = result;

    if (args.baseline) {
      const { kept, suppressed } = applyBaseline(result.findings, readBaseline(args.baseline));
      reported = { ...result, findings: kept, baselineSuppressed: suppressed };
    }

    if (args.format === 'json') {
      process.stdout.write(toJson(reported) + '\n');
    } else if (args.format === 'sarif') {
      process.stdout.write(toSarif(reported));
    } else if (args.format === 'shields') {
      // Emit the red or green gate state and exit 0 so CI can publish either
      // result. Hard analysis errors have already failed above. A baseline, when
      // supplied, affects the badge exactly as it affects the normal CI gate.
      process.stdout.write(toBadge(reported));

      return;
    } else {
      process.stdout.write(renderTerminal(reported, args.details) + '\n');
    }

    process.exitCode = reported.findings.length > 0 ? 1 : 0;
  } catch (err) {
    process.stderr.write('stopslop: ' + (err as Error).message + '\n');
    process.exitCode = 2;
  }
}

function validateArgs(args: Args): void {
  if (args.base && (args.baseline || args.updateBaseline)) {
    throw new Error('--base is mutually exclusive with --baseline and --update-baseline');
  }

  if (args.updateBaseline && !args.baseline) {
    throw new Error('--update-baseline requires --baseline <file>');
  }
}

main().catch((err: unknown) => {
  process.stderr.write('stopslop: ' + (err as Error).message + '\n');
  process.exitCode = 2;
});
