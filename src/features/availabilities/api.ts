import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';

import { departmentCodeSchema, type DepartmentCode } from '@/features/departments/schema';
import { dateStringSchema } from '@/features/shifts/schema';
import { addDays } from '@/features/shifts/view-utils';
import { scheduleMaximumDate, scheduleToday } from '@/lib/schedule-date-range';
import { resolveInstructorId } from '@/server/auth/resolve-instructor-id';
import { createDb } from '@/server/db/client';
import {
  certifications,
  instructorAvailabilities,
  instructorCertifications,
  instructors,
  shiftAssignments,
  shifts,
  users,
} from '@/server/db/schema';
import { rethrowShiftWriteError } from '@/server/db/shift-writes';
import { requireAuth, requireRole, type AuthVariables } from '@/server/middleware/auth';
import type { Env } from '@/server/types';

import {
  AVAILABILITY_STATUS_MAX_DAYS,
  updateMyAvailabilitiesSchema,
  type AvailabilityStatusInstructor,
} from './schema';

/** YYYY-MM-DD 文字列を UTC 0時の Date に正規化する。 */
function parseDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** Date を API 境界で用いる YYYY-MM-DD に整形する（UTC 基準）。 */
function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** YYYY-MM-DD が実在する暦日か判定する。 */
function isValidCalendarDate(value: string): boolean {
  const [yearString, monthString, dayString] = value.split('-');
  const year = Number(yearString);
  const month = Number(monthString);
  const day = Number(dayString);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** クエリの期間を検証し、UTC 0時に正規化して返す。 */
function parseRange(from: string | undefined, to: string | undefined): { from: Date; to: Date } {
  if (
    !from ||
    !to ||
    !dateStringSchema.safeParse(from).success ||
    !dateStringSchema.safeParse(to).success ||
    !isValidCalendarDate(from) ||
    !isValidCalendarDate(to)
  ) {
    throw new HTTPException(400, {
      message: 'from と to は実在する YYYY-MM-DD で指定してください',
    });
  }
  const range = { from: parseDate(from), to: parseDate(to) };
  if (range.from > range.to) {
    throw new HTTPException(400, { message: 'from は to 以前の日付を指定してください' });
  }
  return range;
}

/** 開始日から終了日まで（両端を含む）の日数を返す。 */
function countDays(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000) + 1;
}

/** 開始日から終了日まで（両端を含む）の全暦日を列挙する。 */
function listDates(from: string, to: string): string[] {
  // 日付文字列の大小比較で打ち切ると西暦9999年の末尾で終わらないため、日数で列挙する
  const length = countDays(parseDate(from), parseDate(to));
  return Array.from({ length }, (_, index) => addDays(from, index));
}

/** インストラクターと日付の組を、集合の照合に使うキーにする。 */
function personDayKey(instructorId: string, date: string): string {
  return `${instructorId}:${date}`;
}

/**
 * 指定部門の資格を持つ ACTIVE のインストラクターごとに、期間内の未入力日を集計する。
 * 本人が申告した日と、公開済みシフト（全部門）に配置された日は未入力に数えない。
 * 未入力の多い順、氏名の読み順（読みがなければ氏名）、ID 順で返す。
 */
async function loadAnswerStatus(
  db: ReturnType<typeof createDb>,
  departmentCode: DepartmentCode,
  from: string,
  to: string,
): Promise<AvailabilityStatusInstructor[]> {
  const range = { from: parseDate(from), to: parseDate(to) };
  const [members, declaredRows, publishedRows] = await Promise.all([
    // 部門の資格を複数持っていても、1人1行にまとめる
    db
      .selectDistinct({
        id: instructors.id,
        lastName: instructors.lastName,
        firstName: instructors.firstName,
        lastNameKana: instructors.lastNameKana,
        firstNameKana: instructors.firstNameKana,
        linkedUserId: users.id,
      })
      .from(instructors)
      .innerJoin(
        instructorCertifications,
        eq(instructorCertifications.instructorId, instructors.id),
      )
      .innerJoin(certifications, eq(certifications.id, instructorCertifications.certificationId))
      .leftJoin(users, and(eq(users.instructorId, instructors.id), eq(users.isActive, true)))
      .where(
        and(eq(instructors.status, 'ACTIVE'), eq(certifications.departmentCode, departmentCode)),
      ),
    db
      .select({
        instructorId: instructorAvailabilities.instructorId,
        date: instructorAvailabilities.date,
      })
      .from(instructorAvailabilities)
      .where(
        and(
          gte(instructorAvailabilities.date, range.from),
          lte(instructorAvailabilities.date, range.to),
        ),
      ),
    db
      .selectDistinct({ instructorId: shiftAssignments.instructorId, date: shifts.date })
      .from(shiftAssignments)
      .innerJoin(shifts, eq(shiftAssignments.shiftId, shifts.id))
      .where(
        and(
          eq(shifts.status, 'PUBLISHED'),
          gte(shifts.date, range.from),
          lte(shifts.date, range.to),
        ),
      ),
  ]);

  // 申告済みの日と公開済み配置の日の和集合を、未入力の候補から除く
  const excluded = new Set(
    [...declaredRows, ...publishedRows].map((row) =>
      personDayKey(row.instructorId, formatDate(row.date)),
    ),
  );
  const dates = listDates(from, to);

  return members
    .map((member) => {
      const unansweredDates = dates.filter((date) => !excluded.has(personDayKey(member.id, date)));
      const name = `${member.lastName} ${member.firstName}`;
      return {
        reading:
          member.lastNameKana && member.firstNameKana
            ? `${member.lastNameKana} ${member.firstNameKana}`
            : name,
        status: {
          instructorId: member.id,
          name,
          unansweredCount: unansweredDates.length,
          unansweredDates,
          lineLinked: member.linkedUserId !== null,
        },
      };
    })
    .sort(
      (left, right) =>
        right.status.unansweredCount - left.status.unansweredCount ||
        left.reading.localeCompare(right.reading, 'ja-JP') ||
        left.status.instructorId.localeCompare(right.status.instructorId),
    )
    .map((entry) => entry.status);
}

/**
 * インストラクター本人の勤務可否申告と、管理者向け一覧を提供する Hono ルート。
 * 本人の書き込みは未来の未割当日のみ許可し、全変更を単一 batch で原子的に反映する。
 */
export const availabilitiesRoute = new Hono<{ Bindings: Env; Variables: AuthVariables }>()
  /** 本人の申告一覧と、その期間中に公開済みの本人配置があり編集不能な日を返す。 */
  .get('/me', requireAuth, async (c) => {
    const db = createDb(c.env.DB);
    const instructorId = await resolveInstructorId(db, c.get('user').userId);
    const range = parseRange(c.req.query('from'), c.req.query('to'));

    const [availabilityRows, lockedRows] = await Promise.all([
      db
        .select()
        .from(instructorAvailabilities)
        .where(
          and(
            eq(instructorAvailabilities.instructorId, instructorId),
            gte(instructorAvailabilities.date, range.from),
            lte(instructorAvailabilities.date, range.to),
          ),
        )
        .orderBy(asc(instructorAvailabilities.date)),
      db
        .selectDistinct({ date: shifts.date })
        .from(shiftAssignments)
        .innerJoin(shifts, eq(shiftAssignments.shiftId, shifts.id))
        .where(
          and(
            eq(shiftAssignments.instructorId, instructorId),
            eq(shifts.status, 'PUBLISHED'),
            gte(shifts.date, range.from),
            lte(shifts.date, range.to),
          ),
        )
        .orderBy(asc(shifts.date)),
    ]);

    return c.json({
      availabilities: availabilityRows.map((row) => ({
        instructorId: row.instructorId,
        date: formatDate(row.date),
        type: row.type,
        note: row.note,
      })),
      lockedDates: lockedRows.map((row) => formatDate(row.date)),
    });
  })
  /** 本人の申告を差分で更新する。全件を upsert し、未入力への解除は受け付けない。 */
  .put(
    '/me',
    requireAuth,
    validator('json', (value, c) => {
      const parsed = updateMyAvailabilitiesSchema.safeParse(value);
      if (!parsed.success) return c.json({ message: parsed.error.message }, 400);
      return parsed.data;
    }),
    async (c) => {
      const db = createDb(c.env.DB);
      const instructorId = await resolveInstructorId(db, c.get('user').userId);
      const input = c.req.valid('json');
      const currentDate = scheduleToday();
      const minimumDate = parseDate(currentDate);
      const maximumDate = scheduleMaximumDate(currentDate);

      for (const change of input.changes) {
        if (!isValidCalendarDate(change.date)) {
          throw new HTTPException(400, { message: `${change.date} は実在しない日付です` });
        }
        if (change.date > maximumDate) {
          throw new HTTPException(400, { message: `勤務可否は ${maximumDate} まで指定できます` });
        }
        if (parseDate(change.date) < minimumDate) {
          throw new HTTPException(400, { message: '過去日の勤務可否は変更できません' });
        }
      }

      const requestedDates = input.changes.map((change) => parseDate(change.date));
      if (requestedDates.length > 0) {
        const lockedRows = await db
          .selectDistinct({ date: shifts.date })
          .from(shiftAssignments)
          .innerJoin(shifts, eq(shiftAssignments.shiftId, shifts.id))
          .where(
            and(
              eq(shiftAssignments.instructorId, instructorId),
              eq(shifts.status, 'PUBLISHED'),
              inArray(shifts.date, requestedDates),
            ),
          );
        if (lockedRows.length > 0) {
          throw new HTTPException(409, {
            message: '公開済みシフトに割り当てられた日の勤務可否は変更できません',
          });
        }
      }

      const operations: BatchItem<'sqlite'>[] = input.changes.map((change) => {
        const date = parseDate(change.date);
        return db
          .insert(instructorAvailabilities)
          .values({
            instructorId,
            date,
            type: change.type,
            note: change.note?.trim() || null,
          })
          .onConflictDoUpdate({
            target: [instructorAvailabilities.instructorId, instructorAvailabilities.date],
            set: { type: change.type, note: change.note?.trim() || null },
          });
      });

      const [first, ...rest] = operations;
      if (first) {
        try {
          await db.batch([first, ...rest]);
        } catch (error) {
          rethrowShiftWriteError(error);
        }
      }
      return c.json({ updatedCount: input.changes.length });
    },
  )
  /**
   * 部門のインストラクターごとの未入力日を返す（MANAGER 以上）。
   * 集計は開始日と日本時間の当日の遅い方から始め、対象日がなければ countFrom を null にする。
   */
  .get('/status', requireAuth, requireRole('MANAGER'), async (c) => {
    const department = departmentCodeSchema.safeParse(c.req.query('departmentCode'));
    if (!department.success) {
      throw new HTTPException(400, { message: 'departmentCode を正しく指定してください' });
    }
    const range = parseRange(c.req.query('from'), c.req.query('to'));
    if (countDays(range.from, range.to) > AVAILABILITY_STATUS_MAX_DAYS) {
      throw new HTTPException(400, {
        message: `期間は ${AVAILABILITY_STATUS_MAX_DAYS} 日以内で指定してください`,
      });
    }

    const from = formatDate(range.from);
    const to = formatDate(range.to);
    const today = scheduleToday();
    const countFrom = from > today ? from : today;
    if (countFrom > to) {
      return c.json({ countFrom: null, to, instructors: [] });
    }
    const db = createDb(c.env.DB);
    return c.json({
      countFrom,
      to,
      instructors: await loadAnswerStatus(db, department.data, countFrom, to),
    });
  })
  /** 全インストラクターの申告を期間指定で返す（MANAGER 以上）。 */
  .get('/', requireAuth, requireRole('MANAGER'), async (c) => {
    const db = createDb(c.env.DB);
    const range = parseRange(c.req.query('from'), c.req.query('to'));
    const instructorId = c.req.query('instructorId');
    const conditions = [
      gte(instructorAvailabilities.date, range.from),
      lte(instructorAvailabilities.date, range.to),
    ];
    if (instructorId) conditions.push(eq(instructorAvailabilities.instructorId, instructorId));

    const rows = await db
      .select()
      .from(instructorAvailabilities)
      .where(and(...conditions))
      .orderBy(asc(instructorAvailabilities.date), asc(instructorAvailabilities.instructorId));
    return c.json(
      rows.map((row) => ({
        instructorId: row.instructorId,
        date: formatDate(row.date),
        type: row.type,
        note: row.note,
      })),
    );
  });
