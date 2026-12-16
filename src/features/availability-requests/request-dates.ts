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
