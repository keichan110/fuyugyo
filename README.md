# fuyugyō

スキー・スノーボードスクール 運営管理システム

## 技術スタック

- **Runtime**: Cloudflare Workers + D1 (SQLite)
- **API サーバー**: Hono
- **フロントエンド**: React 19 + TanStack Router + TanStack Query
- **言語**: TypeScript 6.0 (厳格設定)
- **ビルド**: Vite 8 + @cloudflare/vite-plugin
- **ORM**: Drizzle ORM + Drizzle Kit
- **スタイリング**: Mantine 9 + CSS Modules
- **テスト**: Vitest + @cloudflare/vitest-plugin
- **開発ツール**: ESLint 9, Wrangler
- **認証**: LINE Login API, jose (JWT)
- **その他**: Zod (バリデーション), Tabler Icons (アイコン)
- **パッケージマネージャー**: pnpm
- **Node.js**: >=26.0.0

## 開発環境のセットアップ

1. 依存関係のインストール:

```bash
pnpm install
```

2. データベースのセットアップ:

```bash
pnpm run db:generate
pnpm run db:migrate:local
```

3. ローカル認証用の設定:

`.env.example` の内容を `.dev.vars` にコピーし、`JWT_SECRET` と `LINE_CHANNEL_SECRET`、`POSTINGS_LINK_SECRET`（シフト表の公開リンクの署名用。任意の長いランダムな文字列）を設定する。非機密値の既定値は `wrangler.toml` の `[vars]` を参照。`.dev.vars` はコミットしない。

4. 開発サーバーの起動:

```bash
pnpm run dev
```

並列開発では [T3 Code・worktree のセットアップ手順](docs/settings/worktree-development.md) を参照してください。

## プロジェクト構成

```
.
├── src/
│   ├── index.ts                  # Hono アプリ定義・ルートマウント
│   ├── main.tsx                  # React エントリポイント（SPA）
│   ├── routeTree.gen.ts          # TanStack Router 自動生成ルートツリー
│   ├── styles.css                # グローバルスタイル
│   ├── components/               # Mantine ラッパー（AppButton 等）・共通 UI
│   ├── features/                 # 機能別モジュール（colocation）
│   │   ├── availabilities/       # 出勤可能日の登録・管理
│   │   ├── auth/                 # LINE 認証（API・ガード・コンポーネント）
│   │   ├── certification-requirements/ # 資格要件の設定
│   │   ├── certifications/       # 資格マスタ管理
│   │   ├── dashboard/            # ダッシュボード UI
│   │   ├── department-shift-types/ # 部門別シフト種別
│   │   ├── departments/          # 部門のスキーマ・表示定義
│   │   ├── health/               # ヘルスチェック
│   │   ├── instructors/          # インストラクター管理
│   │   ├── invitations/          # 招待システム
│   │   ├── season-analysis/      # シーズン分析
│   │   ├── shift-types/          # シフト種別管理
│   │   ├── shifts/               # シフト管理・表示
│   │   ├── users/                # ユーザー管理
│   │   └── weather/              # 天気予報・予報地点設定
│   ├── lib/                      # 共有ライブラリ（RPC クライアント・ユーティリティ）
│   ├── routes/                   # TanStack Router ページ定義
│   └── server/                   # サーバーサイド専用コード
│       ├── auth/                 # JWT・LINE 認証・Cookie・ロール
│       ├── db/                   # Drizzle スキーマ・クライアント・エラー
│       ├── middleware/           # Hono ミドルウェア（認証・Rate Limit）
│       └── types.ts              # Cloudflare Env 型定義
├── drizzle/                      # Drizzle マイグレーション SQL
├── test/                         # 統合テスト（Vitest + Cloudflare Workers Pool）
├── public/                       # 静的アセット
├── docs/                         # プロジェクトドキュメント
├── vite.config.ts                # Vite 設定（React + TanStack Router + Cloudflare）
├── vitest.config.ts              # Vitest 設定（D1 マイグレーション付き）
├── drizzle.config.ts             # Drizzle Kit 設定
├── wrangler.toml                 # Cloudflare Workers 設定
├── tsconfig.json                 # TypeScript 設定（クライアント + サーバー）
└── tsconfig.worker.json          # TypeScript 設定（Worker 用）
```

### features ディレクトリ構成

各 feature は責務に応じて以下のファイルを配置する（すべてが必須ではない）:

```
features/<name>/
├── api.ts            # Hono ルート定義（サーバーサイド）
├── schema.ts         # Zod バリデーションスキーマ
├── queries.ts        # TanStack Query フック（クライアントサイド）
└── components/       # React コンポーネント
```

## 主要機能

### 管理者機能

- **部門別設定**: 部門ごとのシフト種別・資格要件の設定
- **資格マスタ管理**: 資格情報・必要資格レベル・部門関連付け
- **インストラクター管理**: 個人情報・資格情報・有効状態管理
- **シフト種別管理**: シフトの種類・時間帯・必要資格設定
- **シフト管理**: シフト作成・編集・インストラクター割り当て
- **ユーザー管理**: LINE 認証ユーザーの権限管理
- **招待管理**: 招待 URL の発行・管理

### メンバー向け機能（認証必須）

- **週別・月別シフト表示**: インストラクター向けシフト表
- **出勤可能日**: 出勤可能日の登録・確認
- **ダッシュボード・天気**: シフト情報と天気予報の表示
- **シーズン分析**: シーズンごとの配置・稼働状況の分析

### API Routes

- `/api/health` - ヘルスチェック
- `/api/auth` - LINE 認証（login, callback, logout, me）
- `/api/instructors` - インストラクター管理 (CRUD)
- `/api/certifications` - 資格管理 (CRUD)
- `/api/shifts` - シフト管理 (CRUD)
- `/api/shift-types` - シフト種別管理 (CRUD)
- `/api/users` - ユーザー管理 (CRUD)
- `/api/invitations` - 招待管理
- `/api/notifications` - 本人宛て通知の一覧・既読化
- `/api/availabilities` - 出勤可能日の登録・管理
- `/api/certification-requirements` - 資格要件の設定
- `/api/department-shift-types` - 部門別シフト種別の設定
- `/api/season-analysis` - シーズン分析
- `/api/weather` - 天気予報・予報地点設定

## 開発用コマンド

### 必須チェック（作業前後）

```bash
pnpm run typecheck    # TypeScript 型チェック
pnpm run lint         # ESLint 静的解析
```

### 日常開発

```bash
pnpm run dev          # 開発サーバー起動（Vite + Wrangler）
pnpm run build        # プロダクションビルド（typecheck 込み）
pnpm run preview      # ビルド成果物のプレビュー
pnpm run deploy       # Cloudflare Workers へデプロイ
```

本番リリースは GitHub Actions の Release ワークフローを手動実行して行う（`main` へのマージではデプロイされない）。リリース・ロールバック・secret 変更の手順は [docs/settings/database-migration-deployment.md](./docs/settings/database-migration-deployment.md) を参照。

### テスト

```bash
pnpm run test             # 全テスト実行（Node スクリプト・既存データの移行・Vitest）
pnpm run test:watch   # ウォッチモード
pnpm run test:coverage    # カバレッジ付き（PR の CI と同じ）
pnpm run test:e2e:smoke   # E2E スモーク（業務フローを含む。PR の CI と同じ）
pnpm run test:e2e         # フル E2E（build 後に Chromium + モバイル WebKit）
```

重要シナリオごとの検証対象・実行範囲・残存リスク、PR・リリースの合格条件は [テスト品質ベースライン](docs/testing/quality-baseline.md) を参照。

### データベース操作

```bash
pnpm run db:generate       # Drizzle マイグレーション SQL 生成
pnpm run db:migrate:local  # ローカル D1 にマイグレーション適用
pnpm run db:studio         # Drizzle Studio 起動
```

## アーキテクチャ特徴

### SPA + API Worker 構成

- **フロントエンド**: Vite でビルドした React SPA を Cloudflare Workers の静的アセットとして配信
- **バックエンド**: Hono による API サーバーが同一 Worker 上で動作
- **ルーティング**: `/api/*` は Worker (Hono) が処理、それ以外は SPA にフォールバック

### Hono RPC

- サーバー側で定義した Hono ルートの型 (`AppType`) をクライアントから `hc<AppType>()` で型安全に呼び出し
- API スキーマの変更がクライアント側に即座に反映される

### 型安全性

- **TypeScript 厳格設定**: strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes 有効
- **Zod バリデーション**: API 入力の型安全性確保
- **Drizzle ORM**: 型安全なデータベースクエリ

### Feature-based アーキテクチャ

- 各機能を `features/` 配下に colocation し、API・スキーマ・クエリ・コンポーネントをまとめて管理
- サーバーサイドコードは `server/` に集約（DB・認証・ミドルウェア）

## 詳細ドキュメント

- [AGENTS.md](./AGENTS.md) - AI 開発ガイダンス（Claude Code・Codex 共通）
- [docs/](./docs/) - 設計ドキュメント
