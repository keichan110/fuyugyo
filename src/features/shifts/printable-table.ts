/**
 * 紙面に載せる日付表記。DB・React に依存しない純粋関数。
 */

import { isJapaneseHoliday, parseDate, WEEKDAY_LABELS } from './view-utils';

/**
 * 紙面用の日付表記を組み立てる（例: 「5（土）」「12（月・祝）」）。
 * 白黒印刷でも曜日と祝日を文字だけで識別できるようにする。
 * @param date - 勤務日（YYYY-MM-DD）
 */
export function printableDateLabel(date: string): string {
  const parsed = parseDate(date);
  const weekday = WEEKDAY_LABELS[parsed.getUTCDay()];
  const holidaySuffix = isJapaneseHoliday(date) ? '・祝' : '';
  return `${parsed.getUTCDate()}（${weekday}${holidaySuffix}）`;
}
