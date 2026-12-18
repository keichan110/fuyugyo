import { lastDateOfMonth, WEEKDAY_LABELS } from '@/lib/date';

import type { ShiftViewItem } from '../schema';
import { weekdayIndex } from '../view-utils';

/** 年が4桁（0100〜9999）の正規の YYYY-MM か。0000〜0099 年と範囲外の月は旧来の計算に任せる。 */
const REGULAR_MONTH_PATTERN = /^(?!00)\d{4}-(0[1-9]|1[0-2])$/;

/** 共通の月末計算の対象外（年 0000〜0099・不正形式・範囲外の月）の日数を Date.UTC で求める。 */
function legacyLastDay(month: string): number {
  const [yearText, monthText] = month.split('-');
  const year = Number(yearText);
  const monthIndex = Number(monthText) - 1;
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** 指定月に含まれる日付を YYYY-MM-DD 形式で列挙する。 */
export function monthDays(month: string): string[] {
  const lastDay = REGULAR_MONTH_PATTERN.test(month)
    ? Number(lastDateOfMonth(month).slice(8, 10))
    : legacyLastDay(month);
  return Array.from({ length: lastDay }, (_, index) => {
    const day = String(index + 1).padStart(2, '0');
    return `${month}-${day}`;
  });
}

/** 指定月の最終日を YYYY-MM-DD で返す。 */
export function monthLastDate(month: string): string {
  const days = monthDays(month);
  return days.at(-1) ?? `${month}-01`;
}

/** 日付とシフト種別から月間編集セルの一意なキーを生成する。 */
export function cellKey(date: string, shiftTypeId: string): string {
  return `${date}:${shiftTypeId}`;
}

/** 月間編集セルのキーを日付とシフト種別へ分解する。 */
export function splitCellKey(key: string): [string, string] {
  const idx = key.indexOf(':');
  return [key.slice(0, idx), key.slice(idx + 1)];
}

/** YYYY-MM-DD 形式の日付に対応する日本語の曜日一文字を返す。 */
export function weekdayLabel(date: string): string {
  return WEEKDAY_LABELS[weekdayIndex(date)] ?? '';
}

/**
 * セルが公開済みか。当該部門の shiftByCell から引き、枠がない・下書きなら false。
 * 公開済みの枠は手動割当・必要人数・自動割当のいずれからも編集できない。
 */
export function isPublishedCell(
  shiftByCell: ReadonlyMap<string, Pick<ShiftViewItem, 'status'>>,
  key: string,
): boolean {
  return shiftByCell.get(key)?.status === 'PUBLISHED';
}

/** 指定種別で公開済みでない（編集できる）日だけを、渡された順序のまま返す。 */
export function editableDays(
  days: readonly string[],
  shiftTypeId: string,
  shiftByCell: ReadonlyMap<string, Pick<ShiftViewItem, 'status'>>,
): string[] {
  return days.filter((date) => !isPublishedCell(shiftByCell, cellKey(date, shiftTypeId)));
}

/** 今日より後の日だけを、渡された順序のまま返す。 */
export function bulkEditableDays(days: readonly string[], today: string): string[] {
  return days.filter((date) => date > today);
}
