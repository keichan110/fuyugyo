import { parseDate } from '@/lib/date';

/**
 * 日本時間で締切日の翌日以降かを返す。締切当日は受付中として扱う。
 * @param deadlineDate - 回答締切日（YYYY-MM-DD）
 * @param today - 日本時間の今日（YYYY-MM-DD）
 */
export function isDeadlinePassed(deadlineDate: string, today: string): boolean {
  return today > deadlineDate;
}

/**
 * 日本時間で対象終了日の翌日以降かを返す。終了した依頼は画面に表示しない。
 * @param endDate - 対象終了日（YYYY-MM-DD）
 * @param today - 日本時間の今日（YYYY-MM-DD）
 */
export function isRequestEnded(endDate: string, today: string): boolean {
  return today > endDate;
}

/** 締切の何日前から「締切間近」にするか。 */
const DEADLINE_SOON_DAYS = 3;

/** 回答締切の状態。`soon` は締切間近で、残りのカレンダー日数を持つ。 */
export type DeadlineStatus =
  | { kind: 'open' }
  | { kind: 'soon'; remainingDays: number }
  | { kind: 'today' }
  | { kind: 'passed' };

/**
 * 回答締切の状態を、日本時間の暦日の差で判定する。
 * @param deadlineDate - 回答締切日（YYYY-MM-DD）
 * @param today - 日本時間の今日（YYYY-MM-DD）
 */
export function getDeadlineStatus(deadlineDate: string, today: string): DeadlineStatus {
  if (isDeadlinePassed(deadlineDate, today)) return { kind: 'passed' };
  const remainingDays =
    (parseDate(deadlineDate).getTime() - parseDate(today).getTime()) / (24 * 60 * 60 * 1000);
  if (remainingDays === 0) return { kind: 'today' };
  return remainingDays <= DEADLINE_SOON_DAYS ? { kind: 'soon', remainingDays } : { kind: 'open' };
}
