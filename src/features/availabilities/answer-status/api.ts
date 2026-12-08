import { and, eq, gte, lte, type SQLWrapper } from 'drizzle-orm';

import type { DepartmentCode } from '@/features/departments/schema';
import { addDays, formatDate, parseDate } from '@/lib/date';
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

/**
 * ACTIVE 在籍で、指定部門の資格を持つ条件。
 * 回答状況・催促・本人向けの回答依頼で共有する。`instructors` と `certifications` を結合して使う。
 * 資格マスタの有効フラグは条件に含めない。
 * @param department - 部門コード、または部門コードの列
 */
export function activeDepartmentMember(department: string | SQLWrapper) {
  return and(eq(instructors.status, 'ACTIVE'), eq(certifications.departmentCode, department));
}

/**
 * 指定部門の資格を持つ ACTIVE のインストラクターと、期間内に未入力へ数えない日を読む。
 * 本人が申告した日と、公開済みシフト（全部門）に配置された日の和集合を除外日とする。
 * 未入力の定義はここに集約し、管理画面の回答状況と回答依頼の催促で共有する。
 */
async function loadMembersWithExcludedDays(
  db: Database,
  departmentCode: DepartmentCode,
  from: string,
  to: string,
) {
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
      .where(activeDepartmentMember(departmentCode)),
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

  // 申告済みの日と公開済み配置の日の和集合を、インストラクターごとに持つ
  const excludedByInstructor = new Map<string, Set<string>>();
  for (const row of [...declaredRows, ...publishedRows]) {
    const days = excludedByInstructor.get(row.instructorId) ?? new Set<string>();
    days.add(formatDate(row.date));
    excludedByInstructor.set(row.instructorId, days);
  }
  return { members, excludedByInstructor };
}

/** 催促の宛先判定に使う、日付配列を持たない未入力の要約。 */
export type UnansweredSummary = {
  instructorId: string;
  /** 有効なユーザーに連携していなければ null */
  linkedUserId: string | null;
  unansweredCount: number;
  /** 期間内で最初の未入力日。未入力がなければ null */
  firstUnansweredDate: string | null;
};

/**
 * 回答状況と同じ定義で、インストラクターごとの未入力日数と最初の未入力日だけを返す。
 * 日付の配列を作らないため、期間が長くても人数に比例する量で処理できる。
 */
export async function loadUnansweredSummary(
  db: Database,
  departmentCode: DepartmentCode,
  from: string,
  to: string,
): Promise<UnansweredSummary[]> {
  const { members, excludedByInstructor } = await loadMembersWithExcludedDays(
    db,
    departmentCode,
    from,
    to,
  );
  const totalDays = countDays(parseDate(from), parseDate(to));
  return members.map((member) => {
    const excluded = excludedByInstructor.get(member.id) ?? new Set<string>();
    // 除外日はすべて期間内なので、全日数からの差が未入力日数になる
    const unansweredCount = totalDays - excluded.size;
    // 先頭から連続する除外日を飛ばすだけなので、走査は除外日数 + 1 回で終わる
    let first = from;
    for (let step = 0; unansweredCount > 0 && excluded.has(first); step += 1) {
      first = addDays(from, step + 1);
    }
    return {
      instructorId: member.id,
      linkedUserId: member.linkedUserId,
      unansweredCount,
      firstUnansweredDate: unansweredCount > 0 ? first : null,
    };
  });
}

/**
 * 指定部門の資格を持つ ACTIVE のインストラクターごとに、期間内の未入力日を集計する。
 * 未入力の多い順、氏名の読み順（読みがなければ氏名）、ID 順で返す。
 * 期間の日数に比例する配列を作るため、呼び出し側が期間の上限を課すこと。
 */
export async function loadAnswerStatus(
  db: Database,
  departmentCode: DepartmentCode,
  from: string,
  to: string,
): Promise<AnswerStatusEntry[]> {
  const { members, excludedByInstructor } = await loadMembersWithExcludedDays(
    db,
    departmentCode,
    from,
    to,
  );
  const dates = listDates(from, to);

  return members
    .map((member) => {
      const excluded = excludedByInstructor.get(member.id);
      const unansweredDates = dates.filter((date) => !excluded?.has(date));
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
