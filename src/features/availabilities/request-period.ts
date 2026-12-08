import { addDays, parseDate } from '@/lib/date';

/** 日付範囲を持つ回答依頼（表示に必要な項目だけ）。 */
export type RequestPeriod = { startDate: string; endDate: string };

/**
 * 表示月に含まれる、いずれかの回答依頼の対象期間に入る日付の集合を返す。
 * 期間の両端を含み、月外の日は含めない。部門が重複しても日付の集合として1つにまとまる。
 * @param requests - 回答依頼の対象期間
 * @param month - 表示月（YYYY-MM）
 */
export function listRequestedDates(
  requests: readonly RequestPeriod[],
  month: string,
): ReadonlySet<string> {
  const monthStart = `${month}-01`;
  const dates = new Set<string>();
  for (const request of requests) {
    // 月外まで走査しないよう、期間を表示月の範囲に切り詰める
    let date = request.startDate > monthStart ? request.startDate : monthStart;
    while (date <= request.endDate && date.startsWith(month)) {
      dates.add(date);
      date = addDays(date, 1);
    }
  }
  return dates;
}

/** 月曜始まりの週で、対象日の枠を左右の隣と一続きにするか。 */
export type RequestedJoins = { left: boolean; right: boolean };

/**
 * 対象日の破線枠を、同じ週で隣り合う対象日と一続きにするかを返す。
 * 週が変わる位置（月曜の左・日曜の右）と、対象外の日・月の端では区切る。
 * @param date - 対象日（YYYY-MM-DD）
 * @param requestedDates - 表示月の対象日の集合
 */
export function getRequestedJoins(
  date: string,
  requestedDates: ReadonlySet<string>,
): RequestedJoins {
  const weekday = parseDate(date).getUTCDay();
  return {
    left: weekday !== 1 && requestedDates.has(addDays(date, -1)),
    right: weekday !== 0 && requestedDates.has(addDays(date, 1)),
  };
}

/**
 * 日本時間で締切日の翌日以降かを返す。締切当日は受付中として扱う。
 * @param deadlineDate - 回答締切日（YYYY-MM-DD）
 * @param today - 日本時間の今日（YYYY-MM-DD）
 */
export function isDeadlinePassed(deadlineDate: string, today: string): boolean {
  return today > deadlineDate;
}

/**
 * 日付ボタンのアクセシブルな名前を、日付・編集不可の理由・対象日の順に組み立てる。
 * @param dateLabel - 日付ラベル
 * @param lockReason - 既存の編集不可理由（なければ空文字）
 * @param requested - 回答依頼の対象日か
 */
export function buildDayAriaLabel(
  dateLabel: string,
  lockReason: string,
  requested: boolean,
): string {
  return `${dateLabel}${lockReason}${requested ? '（回答依頼の対象日）' : ''}`;
}
