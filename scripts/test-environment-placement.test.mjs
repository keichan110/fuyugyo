// Vitest は Workers 環境（*.integration.test.ts・*.workers.test.ts）と Node 環境（その他）の 2 プロジェクトで動かす。
// Node 環境は本番の Workers と標準 API の細部が異なりうるため、サーバーで動くコード
// （サーバー入口 src/index.ts から到達するモジュール）を読み込むテストは必ず Workers 環境で走らせたい。
// このテストは、その振り分けの付け忘れ（Node 側に置かれたままのテスト）を CI で検出する。
// 判定対象はテストが「直接」読み込むモジュール（test/ 配下ヘルパー経由を含む）だけで、
// 画面専用モジュールが内部で読み込むサーバー到達モジュールは本番でもブラウザで動くため問わない。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { findPlacementViolations } from './lib/test-environment-placement.mjs';

/** フィクスチャ用に、親ディレクトリごとファイルを書き出す。 */
function write(root, relativePath, content) {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** サーバー入口・サーバーモジュール・画面専用モジュールを持つ最小のリポジトリを作る。 */
function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'fuyugyo-placement-'));
  write(
    root,
    'src/index.ts',
    "import { serverLogic } from '@/server/logic';\nexport { serverLogic };\n",
  );
  write(
    root,
    'src/server/logic.ts',
    "export { sharedHelper } from '../lib/shared';\nexport const serverLogic = 1;\n",
  );
  write(root, 'src/lib/shared.ts', 'export const sharedHelper = 1;\n');
  write(root, 'src/components/screen-only.ts', 'export const screenOnly = 1;\n');
  return root;
}

test('サーバー到達モジュールを Node 側のテストが読み込むと違反になる', () => {
  const root = createFixture();
  try {
    write(root, 'test/bad.test.ts', "import { serverLogic } from '@/server/logic';\n");
    write(root, 'test/transitive.test.ts', "import { sharedHelper } from '../src/lib/shared';\n");
    const violations = findPlacementViolations({ root });
    assert.deepEqual(
      violations.map((violation) => [violation.testFile, violation.modules]),
      [
        ['test/bad.test.ts', ['src/server/logic.ts']],
        ['test/transitive.test.ts', ['src/lib/shared.ts']],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('test/ のヘルパー経由の読み込みも違反として検出する', () => {
  const root = createFixture();
  try {
    write(root, 'test/helper.ts', "export { serverLogic } from '@/server/logic';\n");
    write(root, 'test/via-helper.test.ts', "import { serverLogic } from './helper';\n");
    const violations = findPlacementViolations({ root });
    assert.equal(violations.length, 1);
    assert.equal(violations[0].testFile, 'test/via-helper.test.ts');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('画面専用モジュールのテストと Workers 側のテストは通す', () => {
  const root = createFixture();
  try {
    write(root, 'test/screen.test.ts', "import { screenOnly } from '@/components/screen-only';\n");
    write(root, 'test/server.workers.test.ts', "import { serverLogic } from '@/server/logic';\n");
    write(root, 'test/api.integration.test.ts', "import { serverLogic } from '@/server/logic';\n");
    assert.deepEqual(findPlacementViolations({ root }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('type-only import / export は無視する', () => {
  const root = createFixture();
  try {
    write(
      root,
      'test/types.test.ts',
      [
        "import type { serverLogic } from '@/server/logic';",
        "import { type sharedHelper } from '@/lib/shared';",
        "export type { serverLogic as Again } from '@/server/logic';",
        '',
      ].join('\n'),
    );
    assert.deepEqual(findPlacementViolations({ root }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('動的 import は値 import として扱う', () => {
  const root = createFixture();
  try {
    write(root, 'test/dynamic.test.ts', "const m = await import('@/server/logic');\n");
    assert.equal(findPlacementViolations({ root }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('値と型が混在する import は値 import があるため違反になる', () => {
  const root = createFixture();
  try {
    write(root, 'test/mixed.test.ts', "import { type serverLogic, b } from '@/server/logic';\n");
    assert.equal(findPlacementViolations({ root }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('export * を含む test/ ヘルパー経由でも違反を検出する', () => {
  const root = createFixture();
  try {
    write(root, 'test/helper.ts', "export * from '@/server/logic';\n");
    write(root, 'test/star.test.ts', "import { serverLogic } from './helper';\n");
    const violations = findPlacementViolations({ root });
    assert.deepEqual(
      violations.map((violation) => [violation.testFile, violation.modules]),
      [['test/star.test.ts', ['src/server/logic.ts']]],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('拡張子補完（.tsx・/index.ts）で解決して違反を検出する', () => {
  const root = createFixture();
  try {
    write(root, 'src/server/view.tsx', 'export const view = 1;\n');
    write(root, 'src/server/pkg/index.ts', 'export const pkg = 1;\n');
    write(
      root,
      'src/index.ts',
      "import '@/server/logic';\nimport '@/server/view';\nimport '@/server/pkg';\n",
    );
    write(root, 'test/tsx.test.ts', "import { view } from '@/server/view';\n");
    write(root, 'test/index.test.ts', "import { pkg } from '@/server/pkg';\n");
    const violations = findPlacementViolations({ root });
    assert.deepEqual(
      violations.map((violation) => [violation.testFile, violation.modules]),
      [
        ['test/index.test.ts', ['src/server/pkg/index.ts']],
        ['test/tsx.test.ts', ['src/server/view.tsx']],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('.spec.ts も走査対象にする', () => {
  const root = createFixture();
  try {
    write(root, 'test/legacy.spec.ts', "import { serverLogic } from '@/server/logic';\n");
    assert.deepEqual(
      findPlacementViolations({ root }).map((violation) => violation.testFile),
      ['test/legacy.spec.ts'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('現行リポジトリで、サーバーで動くコードを読み込むテストが Node 環境に残っていない', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const violations = findPlacementViolations({ root });
  const message = violations
    .map(
      (violation) =>
        `${violation.testFile} が ${violation.modules.join(', ')} を読み込んでいます。` +
        '`*.workers.test.ts` にリネームすること（D1・API を使う統合テストなら `*.integration.test.ts`）',
    )
    .join('\n');
  assert.equal(violations.length, 0, message);
});
