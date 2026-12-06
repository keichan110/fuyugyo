import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
    },
  },
  test: {
    // Vitest は 2 プロジェクトに分けて実行する。振り分けルール:
    // - 本番で Workers 上で動くコード（サーバーの入口 src/index.ts から到達するモジュール）を
    //   直接読み込むテストは `*.workers.test.ts`、D1・API を使う統合テストは `*.integration.test.ts`。
    //   どちらも Workers 環境（workers プロジェクト）で動かす
    // - それ以外（画面専用ロジック・純粋関数など）は Node 環境（node プロジェクト）で動かす。
    //   画面専用モジュールが内部でサーバー到達モジュール（両側で使う schema.ts など）を読み込むのは
    //   本番でもブラウザで動くため問題なく、判定はテストが直接読み込むモジュールに限る
    // 振り分けの付け忘れは scripts/test-environment-placement.test.mjs が検査する。
    // ルートの設定は coverage など全体に効く項目のみ。プラグインはルートに置かず workers 側だけに持たせる
    projects: [
      {
        extends: true,
        plugins: [
          cloudflareTest(async () => {
            // Drizzle が生成したマイグレーション SQL を読み込み、テスト用 D1 に適用する
            const migrations = await readD1Migrations('./drizzle');
            return {
              wrangler: { configPath: './wrangler.toml' },
              miniflare: {
                d1Databases: ['DB'],
                bindings: {
                  // SENTRY_DSN は wrangler.toml に無いが、念のため空にしてテストから通知しない。
                  SENTRY_DSN: '',
                  TEST_MIGRATIONS: migrations,
                  // 認証テスト用の固定シークレット（本番は `wrangler secret` で注入）
                  JWT_SECRET: 'test-jwt-secret-at-least-32-bytes-long-000',
                  LINE_CHANNEL_SECRET: '0123456789abcdef0123456789abcdef',
                  // ローカルの .env にある旧設定に左右されず、セッション仕様を検証する
                  JWT_EXPIRES_IN: '2h',
                  JWT_REFRESH_INTERVAL: '15m',
                  JWT_ABSOLUTE_EXPIRES_IN: '7d',
                },
              },
            };
          }),
        ],
        test: {
          name: 'workers',
          include: ['test/**/*.integration.test.ts', 'test/**/*.workers.test.ts'],
          setupFiles: ['./test/apply-migrations.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['test/**/*.{test,spec}.ts'],
          exclude: ['test/**/*.integration.test.ts', 'test/**/*.workers.test.ts'],
          // Workers 実行環境は常に UTC のため、Node 側もタイムゾーンを揃える
          env: { TZ: 'UTC' },
        },
      },
    ],
    // `--coverage` 指定時のみ有効。Workers プールは V8 カバレッジ非対応のため Istanbul を使う
    coverage: {
      provider: 'istanbul',
      // テストから一度も読み込まれないファイルも 0% として数え、未テストの追加を全体値に反映する
      include: ['src/**/*.{ts,tsx}'],
      // TanStack Router の自動生成ファイルはテスト対象のコードではないため除く
      exclude: ['src/routeTree.gen.ts'],
      reporter: ['text-summary', 'json-summary'],
      // 現状値から数ポイント下げた下限。UI 層は E2E が主体のため個別には縛らず、全体値にのみ含める
      thresholds: {
        statements: 49,
        branches: 36,
        functions: 38,
        lines: 50,
        'src/server/**': { statements: 90, branches: 87, functions: 80, lines: 90 },
        'src/features/*/api.ts': { statements: 95, branches: 83, functions: 99, lines: 95 },
        'src/features/*/schema.ts': { statements: 96, branches: 90, functions: 92, lines: 97 },
      },
    },
  },
});
