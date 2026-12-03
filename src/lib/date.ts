/**
 * 日付ユーティリティ。UTC 基準の暦日変換と日本時間オフセットを集約する。
 * サーバー・クライアント双方から使うため、他モジュールへ依存しない。
 */

/** 日本時間（UTC+9）のオフセット（ミリ秒）。 */
export const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 曜日ラベル（日〜土）。`getUTCDay()` の値でそのまま引ける。 */
export const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土'] as const;

/** YYYY-MM-DD を UTC 0時の Date に変換する。 */
export function parseDate(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

/** Date を YYYY-MM-DD（UTC 基準）へ整形する。 */
export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** YYYY-MM-DD に days 日加算した YYYY-MM-DD を返す（UTC 基準。月・年またぎに対応）。 */
export function addDays(dateStr: string, days: number): string {
  const date = parseDate(dateStr);
  date.setUTCDate(date.getUTCDate() + days);
  return formatDate(date);
}

/**
 * YYYY-MM-DD が実在する暦日か判定する。
 * `Date.UTC` は 2026-02-31 のような値を翌月へ丸めるため、年月日を突き合わせて検出する。
 * 年 0〜99 は `Date.UTC` が 1900 年代として扱うため不正と判定される（既存仕様を維持）。
 */
export function isValidCalendarDate(value: string): boolean {
  const [yearString, monthString, dayString] = value.split('-');
  const year = Number(yearString);
  const month = Number(monthString);
  const day = Number(dayString);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * YYYY-MM の月末日を YYYY-MM-DD で返す。
 * 1日を UTC でパースして翌月の0日へ進めるため、年 0000〜0099 も暦年として扱う。
 * 不正な月は Invalid Date となり、整形時に RangeError を投げる。
 */
export function lastDateOfMonth(month: string): string {
  const date = parseDate(`${month}-01`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  date.setUTCDate(0);
  return formatDate(date);
}
