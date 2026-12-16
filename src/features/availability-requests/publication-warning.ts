import { scheduleToday } from '@/lib/schedule-date-range';

import { isDeadlinePassed } from './request-dates';
import type { AvailabilityRequest } from './schema';

/**
 * 新規に公開する日が回答依頼の対象期間に重なり、日本時間の今日が締切日以前なら、その依頼を返す。
 * 公開の取り消しだけの操作、締切日の翌日以降、期間の重なりがない場合は null。
 *
 * @param request - 部門の回答依頼。未設定は null
 * @param publishingDates - 今回新たに公開する日（YYYY-MM-DD）
 * @param now - 現在日時（テストで差し替える）
 */
export function findPublicationConflict(
  request: AvailabilityRequest | null | undefined,
  publishingDates: readonly string[],
  now = new Date(),
): AvailabilityRequest | null {
  if (!request || isDeadlinePassed(request.deadlineDate, scheduleToday(now))) return null;
  const overlaps = publishingDates.some(
    (date) => date >= request.startDate && date <= request.endDate,
  );
  return overlaps ? request : null;
}
