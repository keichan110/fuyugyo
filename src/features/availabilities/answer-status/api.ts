import { and, eq, gte, lte } from 'drizzle-orm';

import type { DepartmentCode } from '@/features/departments/schema';
import { addDays } from '@/features/shifts/view-utils';
import type { Database } from '@/server/db/client';
import {
  certifications,
  instructorAvailabilities,
  instructorCertifications,
  instructors,
  shiftAssignments,
  shifts,
  users,
} from '@/server/db/schema';

import type { AvailabilityStatusInstructor } from '../schema';

/** 回答状況の1名分。催促の宛先判定のため、連携済みの有効ユーザー ID も持つ。 */
export type AnswerStatusEntry = AvailabilityStatusInstructor & { linkedUserId: string | null };

/** YYYY-MM-DD 文字列を UTC 0時の Date に正規化する。 */
export function parseDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/** Date を API 境界で用いる YYYY-MM-DD に整形する（UTC 基準）。 */
export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** 開始日から終了日まで（両端を含む）の日数を返す。 */
export function countDays(from: Date, to: Date): number {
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
 * 管理画面の回答状況と、回答依頼の催促対象の判定で共有する。
 */
export async function loadAnswerStatus(
  db: Database,
  departmentCode: DepartmentCode,
  from: string,
  to: string,
): Promise<AnswerStatusEntry[]> {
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
          linkedUserId: member.linkedUserId,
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
