/**
 * LIFF の公開設定（サーバー専用）。画面が LIFF SDK を初期化するために認証前に参照する。
 */

import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { Env } from '@/server/types';

import { parseLiffId } from './url';

/** LIFF の公開設定の Hono ルート。 */
export const liffRoute = new Hono<{ Bindings: Env }>()
  /** 公開情報の LIFF ID だけを返す。未設定または不正な環境では 404 */
  .get('/config', (c) => {
    const liffId = parseLiffId(c.env.LINE_LIFF_URL);
    if (!liffId) {
      throw new HTTPException(404, { message: 'LIFF is not configured' });
    }
    return c.json({ liffId });
  });
