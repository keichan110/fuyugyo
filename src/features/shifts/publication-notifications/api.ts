import { and, asc, eq, exists, gte, inArray, lt, notExists, or, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';

import { DEPARTMENT_LABELS, type DepartmentCode } from '@/features/departments/schema';
import {
  buildNotificationContentUpdate,
  buildNotificationDeletes,
  buildNotificationStatements,
} from '@/features/notifications/api';
import { addDays, formatDate, lastDateOfMonth, parseDate } from '@/lib/date';
import type { Database } from '@/server/db/client';
import {
  departmentShiftTypes,
  notifications,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '@/server/db/schema';

/** 今回の操作で下書きから公開する保存済みの枠。 */
export type PublishingShift = {
  id: string;
  /** 公開を書き込んだ後の更新世代 */
  revision: number;
};

/** 公開通知の組み立て条件。 */
export type ShiftPublicationNotificationScope = {
  departmentCode: DepartmentCode;
  /** 公開操作の対象月（YYYY-MM） */
  month: string;
  /** 今回の操作で下書きから公開する保存済みの枠 */
  publishing: readonly PublishingShift[];
  /** 今回の操作で公開済みから下書きに変わる枠の ID */
  unpublishing: readonly string[];
};

/**
 * 公開操作を識別するイベントキーを組み立てる。
 * 枠 ID 順に並べて要求順への依存をなくし、更新世代を含めて取り消し後の再公開を別の出来事にする。
 */
function buildEventKey(publishing: readonly PublishingShift[]): string {
  const slots = publishing
    .map(({ id, revision }): [string, number] => [id, revision])
    .sort(([left], [right]) => (left < right ? -1 : 1));
  return `shift-publication:v1:${JSON.stringify(slots)}`;
}

/**
 * シフト公開・公開解除に伴う通知のステートメントを組み立てる。
 * 本文とリンクは事前に読み込んだ枠に今回の変更を反映して作る。
 * 呼び出し元が公開状態の更新の後ろに並べ、同じ db.batch で確定させる。
 *
 * @param db - Drizzle クライアント
 * @param scope - 公開・公開解除の対象
 * @returns 実行順に並べた通知のステートメント
 */
export async function buildShiftPublicationNotificationStatements(
  db: Database,
  { departmentCode, month, publishing, unpublishing }: ShiftPublicationNotificationScope,
): Promise<BatchItem<'sqlite'>[]> {
  if (publishing.length === 0 && unpublishing.length === 0) return [];

  const replaceKey = `shift-publication:${departmentCode}:${month}`;
  const publishingIds = new Set(publishing.map(({ id }) => id));
  const unpublishingIds = new Set(unpublishing);
  const monthScope = and(
    eq(shifts.departmentCode, departmentCode),
    gte(shifts.date, parseDate(`${month}-01`)),
    lt(shifts.date, parseDate(addDays(lastDateOfMonth(month), 1))),
  );
  const [assignments, existing] = await Promise.all([
    db
      .select({
        userId: users.id,
        isActive: users.isActive,
        shiftId: shifts.id,
        date: shifts.date,
        shiftTypeName: shiftTypes.name,
      })
      .from(shifts)
      .innerJoin(shiftAssignments, eq(shiftAssignments.shiftId, shifts.id))
      .innerJoin(users, eq(users.instructorId, shiftAssignments.instructorId))
      .innerJoin(shiftTypes, eq(shiftTypes.id, shifts.shiftTypeId))
      .leftJoin(
        departmentShiftTypes,
        and(
          eq(departmentShiftTypes.departmentCode, shifts.departmentCode),
          eq(departmentShiftTypes.shiftTypeId, shifts.shiftTypeId),
        ),
      )
      .where(
        and(
          monthScope,
          or(
            eq(shifts.status, 'PUBLISHED'),
            publishingIds.size ? inArray(shifts.id, [...publishingIds]) : undefined,
          ),
        ),
      )
      .orderBy(
        asc(shifts.date),
        asc(sql`COALESCE(${departmentShiftTypes.sortOrder}, 2147483647)`),
        asc(shifts.shiftTypeId),
      ),
    unpublishing.length
      ? db
          .select({ id: notifications.id, userId: notifications.userId })
          .from(notifications)
          .where(eq(notifications.replaceKey, replaceKey))
      : [],
  ]);

  const linesByUser = new Map<string, { lines: string[]; actionUrl: string }>();
  const recipients = new Set<string>();
  for (const assignment of assignments) {
    if (unpublishingIds.has(assignment.shiftId)) continue;
    const date = formatDate(assignment.date);
    const content = linesByUser.get(assignment.userId) ?? {
      lines: [],
      actionUrl: `/shifts?date=${date}`,
    };
    content.lines.push(
      `${date} / ${DEPARTMENT_LABELS[departmentCode]} / ${assignment.shiftTypeName}`,
    );
    linesByUser.set(assignment.userId, content);
    if (assignment.isActive && publishingIds.has(assignment.shiftId)) {
      recipients.add(assignment.userId);
    }
  }

  const statements: BatchItem<'sqlite'>[] = [];
  for (const { id, userId } of existing) {
    const content = linesByUser.get(userId);
    if (content) {
      statements.push(
        buildNotificationContentUpdate(db, id, {
          body: content.lines.join('\n'),
          actionUrl: content.actionUrl,
        }),
      );
    }
  }

  // 並行して別の枠が公開されていたら、その勤務が残る本人の通知は消さない。
  statements.push(
    ...buildNotificationDeletes(
      db,
      existing.map(({ userId }) => userId),
      replaceKey,
      {
        condition: notExists(
          db
            .select({ one: sql`1` })
            .from(shifts)
            .innerJoin(shiftAssignments, eq(shiftAssignments.shiftId, shifts.id))
            .innerJoin(users, eq(users.instructorId, shiftAssignments.instructorId))
            .where(
              and(
                monthScope,
                eq(shifts.status, 'PUBLISHED'),
                eq(users.id, sql`"notifications"."user_id"`),
              ),
            ),
        ),
      },
    ),
  );

  const eventKey = buildEventKey(publishing);
  for (const userId of recipients) {
    const content = linesByUser.get(userId);
    if (!content) continue;
    // 公開状態の更新後に、有効な本人が今回公開した枠を今も担当しているか照合する。
    const condition = exists(
      db
        .select({ one: sql`1` })
        .from(users)
        .innerJoin(shiftAssignments, eq(users.instructorId, shiftAssignments.instructorId))
        .where(
          and(
            eq(users.id, userId),
            eq(users.isActive, true),
            inArray(shiftAssignments.shiftId, [...publishingIds]),
          ),
        ),
    );
    for (const group of buildNotificationStatements(
      db,
      [
        {
          type: 'shift-publication',
          userId,
          title: 'シフトが公開されました',
          body: content.lines.join('\n'),
          actionUrl: content.actionUrl,
          eventKey,
          replaceKey,
        },
      ],
      { condition },
    )) {
      statements.push(...group);
    }
  }
  return statements;
}
