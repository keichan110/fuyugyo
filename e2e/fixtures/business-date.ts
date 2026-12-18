import { scheduleToday } from '../../src/lib/schedule-date-range.ts';

/** サーバーの当日以前の拒否に影響されず、勤務可否の入力上限（3か月先の月末）にも収まる翌月20日。 */
const today = scheduleToday();
const nextMonth = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);

/** 更新系の業務フローで共有する対象日。ブラウザ間の前提はテスト開始時にリセットする。 */
export const BUSINESS_DATE = `${nextMonth.toISOString().slice(0, 7)}-20`;

/** 業務フローの月間画面に設定する月。 */
export const BUSINESS_MONTH = BUSINESS_DATE.slice(0, 7);

/** 勤務可否カレンダーの日付のアクセシブル名。 */
export const BUSINESS_DATE_LABEL = `${BUSINESS_DATE.slice(0, 4)}年${Number(BUSINESS_DATE.slice(5, 7))}月20日`;

/** 業務フローの対象日から指定日数ずらした日付（YYYY-MM-DD）。 */
export function businessDateOffset(days: number): string {
  const date = new Date(`${BUSINESS_DATE}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
