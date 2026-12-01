import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('writes complete large reports to a pipe before exiting with findings', () => {
  const root = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), 'stopslop-cli-output-'));

  try {
    const branches = Array.from({ length: 20 }, (_, i) => `if (x === ${i}) x++;`).join(' ');
    const functions = Array.from(
      { length: 500 },
      (_, i) => `export function f${i}(x: number) { ${branches} return x; }`,
    );

    writeFileSync(join(fixture, 'sample.ts'), functions.join('\n'));

    for (const format of ['json', 'sarif']) {
      const result = spawnSync(
        process.execPath,
        ['--import', 'tsx', join(root, 'src', 'cli.ts'), fixture, '--fast', '--format', format],
        { cwd: root, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
      );

      expect(result.status).toBe(1);
      expect(result.stdout.length).toBeGreaterThan(65536);
      const report = JSON.parse(result.stdout);
      const results = format === 'json' ? report.findings : report.runs[0].results;
      expect(
        results.filter(
          (finding: { kind?: string; ruleId?: string }) => (finding.kind ?? finding.ruleId) === 'cognitive-complexity',
        ),
      ).toHaveLength(500);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

it('reports weighted extraction candidates even when the LCOM4 gate is clean', () => {
  const root = process.cwd();
  const fixture = mkdtempSync(join(tmpdir(), 'stop-slop-cli-extraction-'));
  const cli = join(root, 'src', 'cli.ts');

  try {
    writeFileSync(
      join(fixture, 'stopslop.json'),
      JSON.stringify({
        godModule: { minMembers: 6, minClusters: 3, minComplexity: 1 },
        cognitiveComplexity: false,
      }),
    );
    writeFileSync(
      join(fixture, 'sample.ts'),
      [
        'const local = 1;',
        'export function first(flag: boolean) { if (flag) second(); return local; }',
        'function second() { first(false); third(false); return local; }',
        'function third(flag: boolean) { if (flag) fourth(); }',
        'function fourth() { third(false); }',
        'function fifth(flag: boolean) { if (flag) sixth(); }',
        'function sixth() { fifth(false); }',
      ].join('\n'),
    );

    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', cli, fixture, '--fast', ...args], {
        cwd: root,
        encoding: 'utf8',
      });

    const text = run();
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain('Extraction suggestions');
    expect(text.stdout).toContain('sample.ts:1');
    expect(text.stdout).toContain('Extract together: first:2, second:3');
    expect(text.stdout).toContain('Uses: second → third');
    const json = run('--format', 'json');
    expect(json.status, json.stderr).toBe(0);
    const report = JSON.parse(json.stdout);
    expect(report.findings).toEqual([]);
    expect(report.extractions).toMatchObject([
      {
        kind: 'god-module',
        file: 'sample.ts',
        groups: expect.arrayContaining([
          {
            functions: [
              { id: 'first', name: 'first', line: 2 },
              { id: 'second', name: 'second', line: 3 },
            ],
            state: [{ id: 'local', name: 'local', line: 1 }],
            incoming: [],
            outgoing: [{ from: 'second', to: 'third' }],
          },
        ]),
      },
    ]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
