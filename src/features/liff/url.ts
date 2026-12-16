/**
 * LIFF URL の解釈と組み立て。サーバー（返信・公開設定 API）で共有する。
 */

/**
 * `LINE_LIFF_URL` に受け付ける形式（`https://liff.line.me/{LIFF ID}`、末尾スラッシュは任意）。
 * Release ワークフローの事前検証と同じ条件にする。
 */
const LIFF_URL_PATTERN = /^https:\/\/liff\.line\.me\/([0-9]+-[A-Za-z0-9]+)\/?$/;

/**
 * LIFF URL から LIFF ID を取り出す。
 *
 * @param liffUrl - `LINE_LIFF_URL` の値
 * @returns LIFF ID。未設定または形式が不正なら null
 */
export function parseLiffId(liffUrl: string | undefined): string | null {
  return liffUrl?.match(LIFF_URL_PATTERN)?.[1] ?? null;
}

/**
 * 指定日のシフト表を LINE 内で開く LIFF URL を作る。
 *
 * @param liffUrl - `LINE_LIFF_URL` の値
 * @param date - 開く日付（YYYY-MM-DD）
 * @returns LIFF ID を保持した `/shifts?date=...` 付きの URL。LIFF URL が未設定または不正なら null
 */
export function buildShiftsLiffUrl(liffUrl: string | undefined, date: string): string | null {
  const liffId = parseLiffId(liffUrl);
  if (!liffId) return null;
  const url = new URL(`https://liff.line.me/${liffId}/shifts`);
  url.searchParams.set('date', date);
  return url.href;
}
