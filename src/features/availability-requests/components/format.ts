/** 回答依頼の日付（YYYY-MM-DD）を表示用の YYYY/MM/DD にする。 */
export function formatRequestDate(date: string): string {
  return date.replaceAll('-', '/');
}
