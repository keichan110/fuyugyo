import type { BrowserWorker } from '@cloudflare/puppeteer';
import type { D1Database, Fetcher, Queue, R2Bucket, RateLimit } from '@cloudflare/workers-types';

/**
 * Worker のバインディング型。Hono の `Bindings` および各 `c.env` の型として使う。
 * シークレット（JWT_SECRET, LINE_CHANNEL_SECRET 等）は `wrangler secret` で注入する。
 */
export type Env = {
  /** Worker 用の公開可能な DSN（Vars で注入。未設定なら通知しない） */
  SENTRY_DSN?: string;
  /** デプロイ対象のコミット SHA */
  SENTRY_RELEASE?: string;
  /** D1 データベース */
  DB: D1Database;
  /** 掲示用 PDF を保存する非公開の R2 バケット */
  POSTINGS_BUCKET: R2Bucket;
  /** 掲示用 PDF を生成する Browser Run */
  POSTINGS_BROWSER: BrowserWorker;
  /** 掲示用 PDF の公開リンクを署名するシークレット（`wrangler secret`/`.dev.vars` で注入） */
  POSTINGS_LINK_SECRET?: string;
  /** E2E 専用。`1` かつループバック宛ての発行では固定の PDF を保存する（本番では設定しない） */
  POSTINGS_PDF_FIXTURE?: string;
  /** SPA 静的アセット配信用バインディング */
  ASSETS: Fetcher;
  /** JWT と Cookie の有効期限（例: "2h"） */
  JWT_EXPIRES_IN: string;
  /** JWT を再発行する間隔（例: "15m"） */
  JWT_REFRESH_INTERVAL: string;
  /** 初回ログインからの絶対期限（例: "7d"） */
  JWT_ABSOLUTE_EXPIRES_IN: string;
  /** JWT 署名用シークレット（`wrangler secret`/`.dev.vars` で注入） */
  JWT_SECRET: string;
  /** LINE Login のチャネル ID */
  LINE_CHANNEL_ID: string;
  /** LINE Login のチャネルシークレット（`wrangler secret`/`.dev.vars` で注入） */
  LINE_CHANNEL_SECRET: string;
  /** LINE Messaging API のチャネルシークレット（Webhook 署名の検証鍵。LINE Login とは別） */
  LINE_MESSAGING_CHANNEL_SECRET?: string;
  /** LINE Messaging API のチャネルアクセストークン（返信と個別リッチメニューの割り当てに使う） */
  LINE_MESSAGING_CHANNEL_ACCESS_TOKEN?: string;
  /** アプリのベース URL。LINE コールバック URL とログイン後リダイレクトの基点 */
  APP_URL: string;
  /** アプリを LINE 内で開く LIFF URL（公開情報）。未設定なら返信にボタンを付けない */
  LINE_LIFF_URL?: string;
  /** 週次の LINE 配信の準備依頼を登録するキュー */
  WEEKLY_SCHEDULE_PREPARE_QUEUE: Queue;
  /** 週次の LINE 配信の宛先ごとの送信依頼を登録するキュー */
  WEEKLY_SCHEDULE_SEND_QUEUE: Queue;
  /** 認証系エンドポイント用の CF ネイティブ Rate Limiter */
  AUTH_RATE_LIMITER: RateLimit;
  /** 認証済み高コスト read 用の CF ネイティブ Rate Limiter（userId キー、issue #214） */
  READ_RATE_LIMITER: RateLimit;
};
