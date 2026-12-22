/**
 * 掲示用シフト表の生成と公開リンクの発行（サーバー専用）。
 */

import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { loadPublishedSchedule } from '@/features/shifts/api';
import { seasonRangeForDate } from '@/features/shifts/workload';
import { scheduleToday } from '@/lib/schedule-date-range';
import { createDb, type Database } from '@/server/db/client';
import { requireAuth, type AuthVariables } from '@/server/middleware/auth';
import type { Env } from '@/server/types';
import { jsonBody } from '@/server/validate';

import { POSTING_LINK_TTL_MS, signPostingToken } from './link-token';
import { buildPostingDocuments, type PostingDocument } from './posting-documents';
import { savePostingPdf, selectPostingPdfRenderer } from './posting-pdf';
import { postingLinkRequestSchema } from './schema';

/**
 * 作成日を含むシーズンの公開済みシフトから、部門ごとの掲示用文書を生成する。
 *
 * @param db - Drizzle の DB クライアント
 * @param createdDate - 作成日（JST の YYYY-MM-DD。当日なら `scheduleToday()`）
 * @returns 部門の定義順の文書。対象の割当がない部門は含まない
 */
export async function loadPostingDocuments(
  db: Database,
  createdDate: string,
): Promise<PostingDocument[]> {
  const season = seasonRangeForDate(createdDate);
  const shifts = await loadPublishedSchedule(db, season.from, season.to);
  return buildPostingDocuments(shifts, createdDate);
}

/** 公開リンクの発行ルート。ログインしていれば、どの部門も発行できる。 */
export const postingsRoute = new Hono<{ Bindings: Env; Variables: AuthVariables }>().post(
  '/links',
  requireAuth,
  jsonBody(postingLinkRequestSchema),
  async (c) => {
    const { departmentCode } = c.req.valid('json');
    const secret = c.env.POSTINGS_LINK_SECRET;
    if (!secret) {
      throw new HTTPException(500, { message: 'リンクの発行に失敗しました' });
    }

    const documents = await loadPostingDocuments(createDb(c.env.DB), scheduleToday());
    const document = documents.find((item) => item.departmentCode === departmentCode);
    if (!document) {
      throw new HTTPException(404, { message: 'この部門には印刷できるシフトがありません' });
    }

    const key = await savePostingPdf(c.env, document, selectPostingPdfRenderer(c.env, c.req.url));
    const expiresAt = Date.now() + POSTING_LINK_TTL_MS;
    const token = await signPostingToken({ departmentCode, key, expiresAt }, secret);
    const url = new URL(`/p/${token}`, c.env.APP_URL);
    // LINE のトークから開いたときに外部ブラウザを使わせる
    url.searchParams.set('openExternalBrowser', '1');

    c.header('Cache-Control', 'no-store');
    return c.json({ url: url.href, expiresAt: new Date(expiresAt).toISOString() });
  },
);
