/**
 * 掲示用シフト表の取得と生成（サーバー専用）。公開ルートは持たず、認可は呼び出し元が担当する。
 */

import { loadPublishedSchedule } from '@/features/shifts/api';
import { seasonRangeForDate } from '@/features/shifts/workload';
import type { Database } from '@/server/db/client';

import { buildPostingDocuments, type PostingDocument } from './posting-documents';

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
