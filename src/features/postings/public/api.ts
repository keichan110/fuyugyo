/**
 * 掲示用 PDF の公開リンク（サーバー専用）。ログインなしで開くため、認証も DB も使わない。
 * トークンを含む URL はログと Sentry に出さない。
 */

import { Hono } from 'hono';

import { captureOperationFailure } from '@/server/sentry';
import type { Env } from '@/server/types';

import { verifyPostingToken } from '../link-token';

/** 公開ルートが使えるバインディング。DB などを参照できないように狭くする */
type PublicPostingBindings = Pick<Env, 'POSTINGS_BUCKET' | 'POSTINGS_LINK_SECRET'>;

/** 画面の体裁を持たない静的な案内ページを作る。 */
function messagePage(message: string): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>シフト表</title></head><body><p>${message}</p></body></html>`;
}

const UNAVAILABLE_PAGE = messagePage(
  'リンクの有効期限が切れています。依頼した人にもう一度送ってもらってください',
);
const RETRY_PAGE = messagePage('シフト表を表示できませんでした。時間をおいて再度お試しください');

/** `/p` 配下に mount する公開リンクの Hono アプリ。 */
export const publicPostingRoute = new Hono<{ Bindings: PublicPostingBindings }>()
  .use('*', async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
    c.res.headers.set('X-Robots-Tag', 'noindex');
  })
  .get('/:token', async (c) => {
    const secret = c.env.POSTINGS_LINK_SECRET;
    if (!secret) {
      captureOperationFailure('postings.public', 'not_configured');
      return c.html(RETRY_PAGE, 500);
    }
    const payload = await verifyPostingToken(c.req.param('token'), secret, Date.now());
    if (!payload) return c.html(UNAVAILABLE_PAGE, 404);

    const object = await c.env.POSTINGS_BUCKET.get(payload.key);
    if (!object) return c.html(UNAVAILABLE_PAGE, 404);
    return c.body(await object.arrayBuffer(), 200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="shifts-${payload.departmentCode}.pdf"`,
    });
  })
  .all('*', (c) => c.html(UNAVAILABLE_PAGE, 404));

publicPostingRoute.onError((_error, c) => {
  // 例外の内容は URL を含み得るため記録せず、固定の操作名だけを通知する
  captureOperationFailure('postings.public', 'storage_error');
  return c.html(RETRY_PAGE, 500);
});
