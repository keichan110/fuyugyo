import assert from 'node:assert/strict';
import test from 'node:test';

import { parseOutput } from './ci-diagnostics.mjs';

const root = '/repo';

test('tsc: 位置・コード・メッセージと継続行を読む', () => {
  const output = [
    "src/a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.",
    '  Types of property x are incompatible.',
    "/repo/src/b.ts(10,3): error TS2304: Cannot find name 'foo'.",
    'Found 2 errors.',
  ].join('\n');
  const { diagnostics } = parseOutput('tsc', output, root);
  assert.deepEqual(diagnostics, [
    {
      file: 'src/a.ts',
      line: 1,
      column: 7,
      rule: 'TS2322',
      severity: 'error',
      message:
        "Type 'string' is not assignable to type 'number'.\nTypes of property x are incompatible.",
    },
    {
      file: 'src/b.ts',
      line: 10,
      column: 3,
      rule: 'TS2304',
      severity: 'error',
      message: "Cannot find name 'foo'.",
    },
  ]);
});

test('eslint: stylish 形式からファイル・行・ルールを読み、絶対パスを相対にする', () => {
  const output = [
    '> fuyugyo@ lint /repo',
    '',
    '/repo/src/zz.ts',
    '  1:1   error  Unexpected var, use let or const instead     no-var',
    "  1:5   warning  'a' is assigned a value but never used  @typescript-eslint/no-unused-vars",
    '  9:2   error  Parsing error: Unexpected token',
    '',
    '✖ 3 problems (2 errors, 1 warning)',
  ].join('\n');
  const { diagnostics } = parseOutput('eslint', output, root);
  assert.deepEqual(
    diagnostics.map(({ file, line, column, rule, severity }) => ({
      file,
      line,
      column,
      rule,
      severity,
    })),
    [
      { file: 'src/zz.ts', line: 1, column: 1, rule: 'no-var', severity: 'error' },
      {
        file: 'src/zz.ts',
        line: 1,
        column: 5,
        rule: '@typescript-eslint/no-unused-vars',
        severity: 'warning',
      },
      { file: 'src/zz.ts', line: 9, column: 2, rule: undefined, severity: 'error' },
    ],
  );
  assert.equal(diagnostics[2].message, 'Parsing error: Unexpected token');
});

test('prettier: 整形が必要なファイルだけを読み、まとめの行は除く', () => {
  const output = [
    'Checking formatting...',
    '[warn] src/a.ts',
    '[warn] src/b.tsx',
    '[warn] Code style issues found in 2 files. Run Prettier with --write to fix.',
  ].join('\n');
  const { diagnostics } = parseOutput('prettier', output, root);
  assert.deepEqual(
    diagnostics.map((item) => item.file),
    ['src/a.ts', 'src/b.tsx'],
  );
  assert.ok(diagnostics.every((item) => item.rule === 'prettier'));
});

const vitestOutput = [
  ' ❯ a.test.ts (2 tests | 1 failed) 4ms',
  '   × adds 3ms',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  a.test.ts > adds',
  'AssertionError: expected 2 to be 3 // Object.is equality',
  '',
  '- Expected',
  '+ Received',
  '',
  ' ❯ a.test.ts:2:36',
  "      2| test('adds', () => { expect(1 + 1).toBe(3); });",
  '',
  'ERROR: Coverage for lines (49.5%) does not meet global threshold (50%)',
].join('\n');

test('vitest: 失敗テストのファイル・名前・行・エラー原文と、カバレッジ閾値の未達を読む', () => {
  const { failedTests, diagnostics } = parseOutput('tests', vitestOutput, root);
  assert.equal(failedTests.length, 1);
  assert.equal(failedTests[0].file, 'a.test.ts');
  assert.equal(failedTests[0].name, 'adds');
  assert.equal(failedTests[0].line, 2);
  assert.match(failedTests[0].message, /AssertionError: expected 2 to be 3/);
  assert.deepEqual(
    diagnostics.map((item) => [item.rule, item.message]),
    [['coverage-threshold', 'Coverage for lines (49.5%) does not meet global threshold (50%)']],
  );
});

test('vitest: 同じ失敗が複数回出力されても 1 件にまとめる', () => {
  const twice = `${vitestOutput}\n${vitestOutput}`;
  assert.equal(parseOutput('tests', twice, root).failedTests.length, 1);
});

test('node:test: 失敗の位置と名前を読み、スタックトレースは含めない', () => {
  const output = [
    '✖ bad one (0.72ms)',
    '✔ good (0.08ms)',
    '',
    '✖ failing tests:',
    '',
    'test at scripts/n.test.mjs:2:1',
    '✖ bad one (0.72ms)',
    '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
    '  ',
    '  1 !== 2',
    '  ',
    '      at TestContext.<anonymous> (file:///repo/scripts/n.test.mjs:2:32)',
  ].join('\n');
  const { failedTests } = parseOutput('tests', output, root);
  assert.equal(failedTests.length, 1);
  assert.deepEqual(
    { name: failedTests[0].name, file: failedTests[0].file, line: failedTests[0].line },
    { name: 'bad one', file: 'scripts/n.test.mjs', line: 2 },
  );
  assert.match(failedTests[0].message, /1 !== 2/);
  assert.doesNotMatch(failedTests[0].message, /TestContext/);
});

test('playwright: 失敗見出しの project・位置・名前・エラーと、件数を読む', () => {
  const output = [
    '  1) [mobile-chromium] › e2e/smoke/login.e2e.ts:12:5 › ログイン › 成功する ─────────────',
    '',
    '    Error: expect(locator).toBeVisible() failed',
    '',
    '    Locator: getByText("ホーム")',
    '',
    '  1 failed',
    '    [mobile-chromium] › e2e/smoke/login.e2e.ts:12:5 › ログイン › 成功する',
    '  3 passed (12.3s)',
  ].join('\n');
  const { failedTests, counts } = parseOutput('playwright', output, root);
  assert.equal(failedTests.length, 1);
  assert.deepEqual(
    {
      name: failedTests[0].name,
      file: failedTests[0].file,
      line: failedTests[0].line,
      project: failedTests[0].project,
    },
    {
      name: 'ログイン › 成功する',
      file: 'e2e/smoke/login.e2e.ts',
      line: 12,
      project: 'mobile-chromium',
    },
  );
  assert.match(failedTests[0].message, /expect\(locator\)\.toBeVisible\(\) failed/);
  assert.deepEqual(counts, { failed: 1, passed: 3 });
});

test('未知の解析器・解析できない出力は空の結果にする（失敗の判定には影響しない）', () => {
  assert.deepEqual(parseOutput('unknown', 'anything', root), { diagnostics: [], failedTests: [] });
  assert.deepEqual(parseOutput('eslint', 'Segmentation fault', root), {
    diagnostics: [],
    failedTests: [],
  });
});

test('ANSI エスケープを除いてから解析する', () => {
  const output = '\u001b[31msrc/a.ts(1,2): error TS1: bad\u001b[39m';
  assert.equal(parseOutput('tsc', output, root).diagnostics[0].message, 'bad');
});
