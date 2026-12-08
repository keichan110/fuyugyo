import { z } from 'zod';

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

/** 回答依頼の期間と締切。締切日 < 対象開始日 ≤ 対象終了日。期間の長さに上限は設けない。 */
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

/** 本人向けの回答依頼。管理用の id は含めない。 */
export const myAvailabilityRequestSchema = availabilityRequestSchema.omit({ id: true });

export type MyAvailabilityRequest = z.infer<typeof myAvailabilityRequestSchema>;

/** 本人向けの回答依頼の取得レスポンス。部門コード順。対象がなければ空配列。 */
export const myAvailabilityRequestsResponseSchema = z.array(myAvailabilityRequestSchema);
