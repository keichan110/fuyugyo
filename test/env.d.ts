import type { D1Migration } from 'cloudflare:test';

// テスト用 D1 のバインディング型。`cloudflare:test` の `env` は `Cloudflare.Env` を参照する。
declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      ASSETS: Fetcher;
      POSTINGS_BUCKET: R2Bucket;
      POSTINGS_BROWSER: import('@cloudflare/puppeteer').BrowserWorker;
      JWT_EXPIRES_IN: string;
      JWT_REFRESH_INTERVAL: string;
      JWT_ABSOLUTE_EXPIRES_IN: string;
      JWT_SECRET: string;
      LINE_CHANNEL_ID: string;
      LINE_CHANNEL_SECRET: string;
      APP_URL: string;
      AUTH_RATE_LIMITER: import('@cloudflare/workers-types').RateLimit;
      READ_RATE_LIMITER: import('@cloudflare/workers-types').RateLimit;
      /** vitest.config.ts の miniflare バインディングから渡されるマイグレーション一覧 */
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
