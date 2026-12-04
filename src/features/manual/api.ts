/**
 * マネージャー向け利用ガイドの配信。
 * 静的アセットの本文・画像を Worker が先に受け、MANAGER 以上にだけ返す。
 * 既存の JWT 検証（Cookie の更新を含む）とロール判定をそのまま使い、
 * 存在を伏せるため未ログイン・権限不足はどちらも 404 にする。
 */

import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';

import { requireAuth, requireRole, type AuthVariables } from '@/server/middleware/auth';
import type { Env } from '@/server/types';

type ManualContext = Context<{ Bindings: Env; Variables: AuthVariables }>;

/** マネージャー向けガイドの配信パス（`public` 側のメンバー向けとは領域を分ける） */
const BASE_PATH = '/manual/manager';
/**
 * 配信を許可するパス。本文と、ビルドが書き出す画像だけを許可リストで受け、
 * 拡張子違い・エンコード・重複スラッシュ・ドットセグメントなどの別名は一致させない。
 */
const PAGE_PATH = `${BASE_PATH}/`;
const IMAGE_PATH = /^\/manual\/manager\/images\/[\w-]+\/[\w.-]+$/;

/** 認証済みの MANAGER 以上かどうか。401/403 は例外にせず false で返し、それ以外の失敗は再送出する */
async function isManager(c: ManualContext): Promise<boolean> {
  let allowed = false;
  try {
    await requireAuth(c, async () => {
      await requireRole('MANAGER')(c, async () => {
        allowed = true;
      });
    });
  } catch (error) {
    if (error instanceof HTTPException && (error.status === 401 || error.status === 403)) {
      return false;
    }
    throw error;
  }
  return allowed;
}

/**
 * 静的アセットを取得する。SPA フォールバックの HTML を画像などと取り違えないよう、
 * ナビゲーション用のヘッダーを持たない新しい要求で取得し、成功以外は null にする。
 */
async function fetchAsset(c: ManualContext, path: string) {
  const asset = await c.env.ASSETS.fetch(new URL(path, c.req.url).href);
  if (asset.status !== 200) return null;
  const contentType = asset.headers.get('content-type') ?? '';
  const expected = path === PAGE_PATH ? 'text/html' : 'image/';
  return contentType.startsWith(expected) ? { body: await asset.arrayBuffer(), contentType } : null;
}

/**
 * マネージャー向け利用ガイドの Hono ルート。
 * RPC の型に含めない（`src/index.ts` で `AppType` のチェーンとは別に mount する）。
 * 成功・失敗のいずれも `private, no-store` とし、共有キャッシュや履歴に残さない。
 */
export const managerManualRoute = new Hono<{ Bindings: Env; Variables: AuthVariables }>()
  .use(
    '*',
    createMiddleware(async (c, next) => {
      c.header('Cache-Control', 'private, no-store');
      c.header('X-Robots-Tag', 'noindex');
      await next();
    }),
  )
  .get('/*', async (c) => {
    if (!(await isManager(c))) return c.text('Not Found', 404);

    const { pathname } = new URL(c.req.url);
    // 末尾スラッシュなしは、認可後にだけ正規の URL へ案内する
    if (pathname === BASE_PATH) return c.redirect(PAGE_PATH, 308);
    if (pathname !== PAGE_PATH && !IMAGE_PATH.test(pathname)) return c.text('Not Found', 404);

    const found = await fetchAsset(c, pathname);
    if (!found) return c.text('Not Found', 404);
    return c.body(found.body, 200, { 'Content-Type': found.contentType });
  });
