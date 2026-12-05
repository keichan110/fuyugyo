import { expect, it } from 'vitest';

import { scripts } from '../package.json';

it('カバレッジ実行がNodeテストの両入口を省略しない', () => {
  // Node側の入口検査自身が除外されても、独立したVitest側から設定の欠落を検出する。
  expect(scripts['test:coverage']).toBe('pnpm run test:scripts && pnpm run test:vitest:coverage');
  // CI は Node テストと分けて、この Vitest のカバレッジ計測と閾値判定だけを実行する。
  expect(scripts['test:vitest:coverage']).toBe('vitest run --coverage --testTimeout=20000');
  expect(scripts['test:scripts']).toBe('node --test scripts/*.test.mjs .github/scripts/*.test.mjs');
});
