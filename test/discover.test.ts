import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discover, globToRegExp } from '../src/discover.js';

describe('globToRegExp', () => {
  it('* matches within a segment only', () => {
    expect(globToRegExp('*.ts').test('a.ts')).toBe(true);
    expect(globToRegExp('*.ts').test('sub/a.ts')).toBe(false);
  });
  it('** matches across segments', () => {
    expect(globToRegExp('**/*.generated.ts').test('a/b/x.generated.ts')).toBe(true);
    expect(globToRegExp('src/**').test('src/a/b.ts')).toBe(true);
  });
});

it('honors Git ignores without losing tracked or new source files', () => {
  const root = mkdtempSync(join(tmpdir(), 'stopslop-discover-git-'));

  try {
    const options = { cwd: root, stdio: 'ignore' as const };
    execFileSync('git', ['init'], options);
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'storybook-static'));
    writeFileSync(join(root, '.gitignore'), 'storybook-static/\n');
    writeFileSync(join(root, 'src/.gitignore'), '*.local.ts\n!keep.local.ts\n');

    for (const file of [
      'src/tracked.local.ts',
      'src/ignored.local.ts',
      'src/keep.local.ts',
      'src/fresh file.ts',
      'storybook-static/bundle.js',
    ]) {
      writeFileSync(join(root, file), 'export const value = 1;\n');
    }

    execFileSync('git', ['add', '-f', 'src/tracked.local.ts'], options);

    const visible = ['fresh file.ts', 'keep.local.ts', 'tracked.local.ts'];
    expect(discover(root, { ignore: [] })).toEqual(visible.map(file => join(root, 'src', file)));
    expect(discover(join(root, 'src'), { ignore: ['keep.local.ts'] })).toEqual([
      join(root, 'src/fresh file.ts'),
      join(root, 'src/tracked.local.ts'),
    ]);
    expect(discover(join(root, 'storybook-static'), { ignore: [] })).toEqual([]);
    const explicit = join(root, 'storybook-static/bundle.js');
    expect(discover(explicit, { ignore: [] })).toEqual([explicit]);

    const trackedArtifact = join(root, 'storybook-static/tracked.js');
    writeFileSync(trackedArtifact, 'export const value = 2;\n');
    execFileSync('git', ['add', '-f', 'storybook-static/tracked.js'], options);
    expect(discover(join(root, 'storybook-static'), { ignore: [] })).toEqual([trackedArtifact]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('discover', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'stopslop-'));
    const w = (rel: string, content = 'export const x = 1;\n') => {
      const abs = join(root, rel);
      mkdirSync(join(abs, '..'), { recursive: true });
      writeFileSync(abs, content);
    };

    w('src/a.ts');
    w('src/b.tsx');
    w('src/keep.js');
    w('src/types.d.ts'); // excluded: .d.ts
    w('src/a.test.ts'); // excluded: test file
    w('test/helper.ts'); // excluded: test dir
    w('fixtures/big.ts'); // excluded: fixtures dir
    w('node_modules/dep/index.ts'); // excluded: node_modules
    w('dist/out.js'); // excluded: dist
    w('src/bundle.js', 'var a=' + 'x'.repeat(3000) + ';\n'); // excluded: bundled long line
    w('src/generated.ts', '// @generated\nexport const y = 2;\n'); // excluded: marker
    w('src/skip.ts'); // excluded via user ignore glob
    // openapi-generator subtree: sentinel file marks the whole dir generated
    w('api-client/.openapi-generator-ignore', '# generated\n');
    w('api-client/configuration.ts');
    w('api-client/model/thing.ts');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('finds real source and applies default + user excludes', () => {
    const files = discover(root, { ignore: ['**/skip.ts'] }).map(f => relative(root, f).split(sep).join('/'));
    expect(files).toContain('src/a.ts');
    expect(files).toContain('src/b.tsx');
    expect(files).toContain('src/keep.js');
    expect(files).not.toContain('src/types.d.ts');
    expect(files).not.toContain('src/a.test.ts');
    expect(files).not.toContain('test/helper.ts');
    expect(files).not.toContain('fixtures/big.ts');
    expect(files).not.toContain('node_modules/dep/index.ts');
    expect(files).not.toContain('dist/out.js');
    expect(files).not.toContain('src/bundle.js');
    expect(files).not.toContain('src/generated.ts');
    expect(files).not.toContain('src/skip.ts');
    // whole openapi-generator subtree skipped via sentinel
    expect(files).not.toContain('api-client/configuration.ts');
    expect(files).not.toContain('api-client/model/thing.ts');
  });
});
