import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const lineSdkImportPattern = {
  group: ['@line/bot-sdk', '@line/bot-sdk/**'],
  allowTypeImports: true,
  message:
    '@line/bot-sdk は型専用の依存です。値 import は禁止です。type import（import type）のみ許可されます。',
};

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      'drizzle/**',
      'src/routeTree.gen.ts',
      'worker-configuration.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // TanStack Router の `export const Route` 等の定数 export は許可する
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  // routes/ は TanStack Router の配線専用で
  // component と定数（Route）の同居が前提のため Fast Refresh 検査を外す
  {
    files: ['src/routes/**/*.{ts,tsx}'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  // LINE 公式 SDK は型専用の依存。値 import は Worker バンドルに混入するため禁止し、
  // 型 import（`import type`）のみ許可する。クライアント境界の設定は同ルールを上書きするため、
  // 下のブロックにも同じパターンを含めている。
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [lineSdkImportPattern] }],
    },
  },
  // クライアントコードからサーバー専用モジュール（api.ts・server/・Worker エントリ）の
  // 値 import を禁止する。type import（`import type`）は RPC 型取得のため許可する。
  // feature 配下のクライアントファイルを広く対象にし、サーバー側の api.ts のみ除外する。
  // schema.ts は isomorphic（zod のみ依存）なので対象に含めても違反は生じない。
  {
    files: [
      'src/features/**/*.{ts,tsx}',
      'src/components/**/*.{ts,tsx}',
      'src/routes/**/*.{ts,tsx}',
      'src/lib/**/*.ts',
      'src/main.tsx',
    ],
    ignores: ['src/features/**/api.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            lineSdkImportPattern,
            {
              group: ['**/api', '**/api.ts', '**/server/**', '@/index'],
              allowTypeImports: true,
              message:
                'クライアントからサーバー専用モジュール（api.ts / server / Worker エントリ）の値 import は禁止です。type import（import type）のみ許可されます。',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
