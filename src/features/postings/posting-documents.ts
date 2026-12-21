/**
 * 公開済みシフトから、部門ごとの掲示用文書を組み立てる純粋関数。
 */

import { departmentCodeSchema, type DepartmentCode } from '@/features/departments/schema';
import type { PublishedShift } from '@/features/shifts/api';

import { renderPostingHtml } from './posting-html';
import { buildPostingSheet } from './posting-sheet';

/** 掲示用文書1部門分（PDF 化する側への入力） */
export type PostingDocument = {
  departmentCode: DepartmentCode;
  /** シーズン開始年（西暦） */
  seasonStartYear: number;
  /** 作成日（JST の YYYY-MM-DD） */
  createdDate: string;
  html: string;
};

/**
 * 公開済みの勤務枠から部門ごとの掲示用文書を組み立てる。
 *
 * @param shifts - 公開済みの勤務枠
 * @param createdDate - 作成日（JST の YYYY-MM-DD）
 * @returns 部門の定義順の文書。対象の割当がない部門は含まない
 */
export function buildPostingDocuments(
  shifts: PublishedShift[],
  createdDate: string,
): PostingDocument[] {
  return departmentCodeSchema.options.flatMap((departmentCode) => {
    const sheet = buildPostingSheet({ departmentCode, createdDate, shifts });
    if (sheet === null) {
      return [];
    }
    return [
      {
        departmentCode,
        seasonStartYear: sheet.seasonStartYear,
        createdDate,
        html: renderPostingHtml(sheet),
      },
    ];
  });
}
