import { addDays } from '@/features/shifts/view-utils';

import { AVAILABILITY_STATUS_MAX_DAYS, type AvailabilityStatusResponse } from './schema';

/**
 * 期間を、回答状況 API の上限日数以内で重ならない区間に分ける（昇順、両端を含む）。
 * @param from - 開始日（YYYY-MM-DD）
 * @param to - 終了日（YYYY-MM-DD）
 */
export function splitStatusRange(from: string, to: string): Array<{ from: string; to: string }> {
  const ranges: Array<{ from: string; to: string }> = [];
  for (let start = from; start <= to; start = addDays(start, AVAILABILITY_STATUS_MAX_DAYS)) {
    const end = addDays(start, AVAILABILITY_STATUS_MAX_DAYS - 1);
    ranges.push({ from: start, to: end < to ? end : to });
  }
  return ranges;
}

/**
 * 区間ごとの回答状況を、期間全体の1つの結果にまとめる。
 * 集計対象日のない区間（countFrom が null）は無視し、各人の未入力日と日数は区間をまたいで合算する。
 * 並びは最初に現れた順を保つ。
 * @param responses - 区間ごとの回答状況（期間の昇順）
 * @param to - 期間全体の終了日
 */
export function mergeStatusResponses(
  responses: readonly AvailabilityStatusResponse[],
  to: string,
): AvailabilityStatusResponse {
  const counted = responses.filter((response) => response.countFrom !== null);
  const byId = new Map<string, AvailabilityStatusResponse['instructors'][number]>();
  for (const response of counted) {
    for (const instructor of response.instructors) {
      const merged = byId.get(instructor.instructorId);
      byId.set(
        instructor.instructorId,
        merged
          ? {
              ...merged,
              unansweredCount: merged.unansweredCount + instructor.unansweredCount,
              unansweredDates: [...merged.unansweredDates, ...instructor.unansweredDates],
            }
          : instructor,
      );
    }
  }
  return { countFrom: counted[0]?.countFrom ?? null, to, instructors: [...byId.values()] };
}
