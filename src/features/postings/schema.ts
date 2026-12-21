/**
 * 掲示用シフト表の公開リンク発行の入出力（サーバー・クライアント共用）。
 */

import { z } from 'zod';

import { departmentCodeSchema } from '@/features/departments/schema';

/** 発行リクエスト */
export const postingLinkRequestSchema = z.object({ departmentCode: departmentCodeSchema });

/** 発行レスポンス */
export const postingLinkSchema = z.object({
  /** 共有する URL */
  url: z.url(),
  /** 失効する日時（ISO 8601） */
  expiresAt: z.iso.datetime(),
});

export type PostingLink = z.infer<typeof postingLinkSchema>;
