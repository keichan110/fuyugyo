import { formatDate, JST_OFFSET_MS } from './date';

/** 日本時間の当日を YYYY-MM-DD で返す。 */
export function scheduleToday(now = new Date()): string {
  return formatDate(new Date(now.getTime() + JST_OFFSET_MS));
}

/** シフトの入力上限となる、翌年の同じ月の末日を返す。 */
export function scheduleMaximumDate(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return formatDate(new Date(Date.UTC(year + 1, month, 0)));
}

/** 勤務可否の入力上限となる、3か月先の月末を返す。 */
export function availabilityMaximumDate(today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return formatDate(new Date(Date.UTC(year, month + 3, 0)));
}

/** 表示月が勤務可否の入力期間を超える場合は、上限月に収める。 */
export function clampAvailabilityMonth(month: string, today: string): string {
  const maximumMonth = availabilityMaximumDate(today).slice(0, 7);
  return month > maximumMonth ? maximumMonth : month;
}

/** 表示月が入力期間の未来側上限を超える場合は、上限月に収める。 */
export function clampScheduleMonth(month: string, today: string): string {
  const maximumMonth = scheduleMaximumDate(today).slice(0, 7);
  return month > maximumMonth ? maximumMonth : month;
}
