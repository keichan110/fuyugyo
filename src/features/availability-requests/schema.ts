import { z } from 'zod';

import { AVAILABILITY_STATUS_MAX_DAYS } from '@/features/availabilities/schema';
import { departmentCodeSchema } from '@/features/departments/schema';
import { dateStringSchema } from '@/features/shifts/schema';

/** YYYY-MM-DD が実在する暦日か判定する。 */
function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** 実在する暦日の YYYY-MM-DD。 */
const calendarDateSchema = dateStringSchema.refine(
  isCalendarDate,
  '実在する日付を指定してください',
);

/** 開始日から終了日まで（両端を含む）の日数。 */
function countDays(startDate: string, endDate: string): number {
  return (
    (new Date(`${endDate}T00:00:00.000Z`).getTime() -
      new Date(`${startDate}T00:00:00.000Z`).getTime()) /
      (24 * 60 * 60 * 1000) +
    1
  );
}

/** 回答依頼の期間と締切。締切日 < 対象開始日 ≤ 対象終了日で、回答状況の集計上限日数に収める。 */
const requestPeriodSchema = z
  .object({
    startDate: calendarDateSchema,
    endDate: calendarDateSchema,
    deadlineDate: calendarDateSchema,
  })
  .superRefine((value, ctx) => {
    if (value.deadlineDate >= value.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['deadlineDate'],
        message: '締切日は対象開始日より前の日付を指定してください',
      });
    }
    if (value.startDate > value.endDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: '対象終了日は対象開始日以降の日付を指定してください',
      });
    } else if (countDays(value.startDate, value.endDate) > AVAILABILITY_STATUS_MAX_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: `対象期間は ${AVAILABILITY_STATUS_MAX_DAYS} 日以内で指定してください`,
      });
    }
  });

/** 回答依頼を設定（上書き）するリクエスト。 */
export const saveAvailabilityRequestSchema = requestPeriodSchema.safeExtend({
  departmentCode: departmentCodeSchema,
});

export type SaveAvailabilityRequestInput = z.infer<typeof saveAvailabilityRequestSchema>;

/** 部門コードを指定するクエリ。 */
export const availabilityRequestQuerySchema = z.object({ departmentCode: departmentCodeSchema });

/** 部門別の回答依頼。上書きのたびに id が変わる。 */
export const availabilityRequestSchema = z.object({
  id: z.string(),
  departmentCode: departmentCodeSchema,
  startDate: dateStringSchema,
  endDate: dateStringSchema,
  deadlineDate: dateStringSchema,
});

export type AvailabilityRequest = z.infer<typeof availabilityRequestSchema>;

/** 回答依頼の取得レスポンス。未設定なら request は null。 */
export const availabilityRequestResponseSchema = z.object({
  request: availabilityRequestSchema.nullable(),
});

/** 回答依頼の取り下げレスポンス。 */
export const deleteAvailabilityRequestResponseSchema = z.object({ deleted: z.boolean() });
