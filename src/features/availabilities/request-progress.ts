import type { MyAvailabilityRequest } from '@/features/availability-requests/schema';

import { getDateEditability, listMonthDates, type StagedAvailability } from './editor';

/**
 * 表示月の回答状況。
 * - `no-target`: 入力できる対象日がない
 * - `unfilled`: 未入力の対象日が残っている
 * - `answered`: 保存済みの回答で対象日がすべて埋まっている
 * - `unsaved`: 未保存の入力を含めれば対象日がすべて埋まる
 */
export type RequestProgress =
  | { kind: 'no-target' }
  | { kind: 'unfilled'; dates: string[] }
  | { kind: 'answered' }
  | { kind: 'unsaved' };

/**
 * 対象期間が表示月に重なる依頼を、締切日の昇順（同日は部門コード順）で返す。
 * @param requests - 本人向けの回答依頼
 * @param month - 表示月（YYYY-MM）
 */
export function listMonthRequests(
  requests: readonly MyAvailabilityRequest[],
  month: string,
): MyAvailabilityRequest[] {
  return requests
    .filter(
      (request) => request.startDate.slice(0, 7) <= month && month <= request.endDate.slice(0, 7),
    )
    .sort(
      (a, b) =>
        a.deadlineDate.localeCompare(b.deadlineDate) ||
        a.departmentCode.localeCompare(b.departmentCode),
    );
}

/**
 * 依頼の対象期間と表示月が重なる、入力可能な日の回答状況を返す。
 * 当日以前・公開済みシフト日など編集できない日は集計しない。
 */
export function getRequestProgress({
  request,
  month,
  today,
  lockedDates,
  saved,
  getCurrent,
}: {
  request: Pick<MyAvailabilityRequest, 'startDate' | 'endDate'>;
  month: string;
  today: string;
  lockedDates: ReadonlySet<string>;
  /** 保存済みの回答がある日 */
  saved: ReadonlyMap<string, unknown>;
  /** 未保存の編集を含む現在値 */
  getCurrent: (date: string) => StagedAvailability | undefined;
}): RequestProgress {
  const targets = listMonthDates(month).filter(
    (date) =>
      request.startDate <= date &&
      date <= request.endDate &&
      getDateEditability(date, today, lockedDates) === 'editable',
  );
  if (targets.length === 0) return { kind: 'no-target' };
  const unfilled = targets.filter((date) => getCurrent(date) === undefined);
  if (unfilled.length > 0) return { kind: 'unfilled', dates: unfilled };
  return { kind: targets.every((date) => saved.has(date)) ? 'answered' : 'unsaved' };
}
