import stylistic from '@stylistic/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

const exportedDeclaration = {
  selector:
    ':matches(ExportNamedDeclaration, ExportDefaultDeclaration)[declaration.type=/^(Function|Class)Declaration$/]',
};

const exportedOverload = {
  selector: ':matches(ExportNamedDeclaration, ExportDefaultDeclaration)[declaration.type="TSDeclareFunction"]',
};

export default [
  {
    ignores: ['dist/**', 'node_modules/**', 'out/**', 'coverage/**'],
  },
  {
    files: ['src/**/*.ts', 'scripts/**/*.{ts,mjs}', 'test/**/*.ts', 'hooks/**/*.mjs', '*.{ts,mjs}'],
    languageOptions: { parser: tsParser },
    plugins: { '@stylistic': stylistic },
    rules: {
      '@stylistic/lines-between-class-members': ['error', 'always', { exceptAfterSingleLine: true }],
      '@stylistic/padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: '*', next: ['function', 'class'] },
        { blankLine: 'always', prev: ['function', 'class'], next: '*' },
        { blankLine: 'always', prev: ['import'], next: '*' },
        { blankLine: 'always', prev: '*', next: ['if', 'for', 'while', 'switch', 'try', 'return', 'throw'] },
        { blankLine: 'always', prev: ['if', 'for', 'while', 'switch', 'try'], next: '*' },
        { blankLine: 'always', prev: ['multiline-const', 'multiline-let', 'multiline-var'], next: '*' },
        { blankLine: 'any', prev: ['import', 'export'], next: ['import', 'export'] },
        { blankLine: 'always', prev: '*', next: exportedDeclaration },
        { blankLine: 'always', prev: exportedDeclaration, next: '*' },
        { blankLine: 'any', prev: ['function-overload', exportedOverload], next: '*' },
      ],
    },
  },
];
