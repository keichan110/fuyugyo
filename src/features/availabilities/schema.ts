import { z } from 'zod';

import { dateStringSchema } from '@/features/shifts/schema';

/** 勤務可否の種別。勤務可・要調整・勤務不可の3状態で申告する。未入力は行が存在しない状態で表す。 */
export const availabilityTypeSchema = z.enum(['AVAILABLE', 'AVOID', 'UNAVAILABLE']);

/** インストラクター1名・1日分の勤務可否申告。 */
export const availabilitySchema = z.object({
  instructorId: z.string(),
  date: dateStringSchema,
  type: availabilityTypeSchema,
  note: z.string().max(500).nullable(),
});

export type Availability = z.infer<typeof availabilitySchema>;

/** 管理者向け勤務可否一覧レスポンス。 */
export const availabilityListSchema = z.array(availabilitySchema);

/** 本人向け勤務可否一覧レスポンス。割当済みで編集不能な日も含む。 */
export const availabilityListResponseSchema = z.object({
  availabilities: availabilityListSchema,
  lockedDates: z.array(dateStringSchema),
});

/** 回答状況を一度に集計できる最大日数（開始日・終了日を含む）。 */
export const AVAILABILITY_STATUS_MAX_DAYS = 62;

/** 回答状況一覧のインストラクター1名分。 */
export const availabilityStatusInstructorSchema = z.object({
  instructorId: z.string(),
  name: z.string(),
  unansweredCount: z.number().int().min(0),
  unansweredDates: z.array(dateStringSchema),
  lineLinked: z.boolean(),
});

export type AvailabilityStatusInstructor = z.infer<typeof availabilityStatusInstructorSchema>;

/** 管理者向け回答状況レスポンス。集計対象日がない場合、countFrom は null で一覧は空になる。 */
export const availabilityStatusResponseSchema = z.object({
  countFrom: dateStringSchema.nullable(),
  to: dateStringSchema,
  instructors: z.array(availabilityStatusInstructorSchema),
});

export type AvailabilityStatusResponse = z.infer<typeof availabilityStatusResponseSchema>;

/** 差分更新の1日分。一度申告した日は未入力に戻せないため、type は必須。 */
export const availabilityChangeSchema = z.object({
  date: dateStringSchema,
  type: availabilityTypeSchema,
  note: z.string().max(500).nullable().optional(),
});

/** 本人の勤務可否を差分で更新するリクエスト。 */
export const updateMyAvailabilitiesSchema = z
  .object({ changes: z.array(availabilityChangeSchema).max(31) })
  .superRefine((value, ctx) => {
    const dates = new Set<string>();
    for (const [index, change] of value.changes.entries()) {
      if (dates.has(change.date)) {
        ctx.addIssue({
          code: 'custom',
          path: ['changes', index, 'date'],
          message: '同じ日付を重複して指定できません',
        });
      }
      dates.add(change.date);
    }
  });

export type UpdateMyAvailabilitiesInput = z.infer<typeof updateMyAvailabilitiesSchema>;
