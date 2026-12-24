import { and, eq, exists, gte, inArray, lt, notExists, or, sql } from 'drizzle-orm';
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

/** 担当者の User を IN 句で読むときの1回あたりの件数。 */
const USER_QUERY_CHUNK_SIZE = 90;

/** 今回の操作で公開通知の対象になる枠。 */
export type PublishingShift = {
  id: string;
  /** 公開を書き込んだ後の更新世代 */
  revision: number;
};

/** 同じ batch で配置を書き換える枠の、保存後の内容。 */
export type FinalShiftSlot = {
  id: string;
  /** 勤務日（YYYY-MM-DD） */
  date: string;
  shiftTypeId: string;
  instructorIds: readonly string[];
};

/** 公開通知の組み立て条件。 */
export type ShiftPublicationNotificationScope = {
  departmentCode: DepartmentCode;
  /** 公開操作の対象月（YYYY-MM） */
  month: string;
  /** 今回の操作で公開する枠。公開を維持して内容を変える枠も含める */
  publishing: readonly PublishingShift[];
  /**
   * 既存の公開通知を見直す枠の ID。公開済みから下書きに変わる枠に加え、
   * 公開を維持して内容を変える枠（publishing にも含める）を指定する
   */
  unpublishing: readonly string[];
  /**
   * 同じ batch で内容を書き換える公開対象の枠。指定した枠は保存済みの配置の代わりに
   * この内容から本文と宛先を作る。省略時は保存済みの配置を使う
   */
  finalSlots?: readonly FinalShiftSlot[];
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

/** 保存後の配置を、担当者に連携した User と枠の表示情報へ展開する。 */
async function loadFinalAssignments(
  db: Database,
  departmentCode: DepartmentCode,
  slots: readonly FinalShiftSlot[],
) {
  const instructorIds = [...new Set(slots.flatMap((slot) => slot.instructorIds))];
  if (instructorIds.length === 0) return [];
  // D1 の1文あたりの変数上限を超えないように分割して読む
  const chunks = Array.from(
    { length: Math.ceil(instructorIds.length / USER_QUERY_CHUNK_SIZE) },
    (_, index) =>
      instructorIds.slice(index * USER_QUERY_CHUNK_SIZE, (index + 1) * USER_QUERY_CHUNK_SIZE),
  );
  const [linkedUsers, types] = await Promise.all([
    Promise.all(
      chunks.map((chunk) =>
        db
          .select({ id: users.id, isActive: users.isActive, instructorId: users.instructorId })
          .from(users)
          .where(inArray(users.instructorId, chunk)),
      ),
    ),
    db
      .select({
        id: shiftTypes.id,
        name: shiftTypes.name,
        sortOrder: departmentShiftTypes.sortOrder,
      })
      .from(shiftTypes)
      .leftJoin(
        departmentShiftTypes,
        and(
          eq(departmentShiftTypes.departmentCode, departmentCode),
          eq(departmentShiftTypes.shiftTypeId, shiftTypes.id),
        ),
      )
      .where(inArray(shiftTypes.id, [...new Set(slots.map((slot) => slot.shiftTypeId))])),
  ]);
  const typeById = new Map(types.map((type) => [type.id, type]));
  return slots.flatMap((slot) => {
    const type = typeById.get(slot.shiftTypeId);
    if (!type) return [];
    const assigned = new Set(slot.instructorIds);
    return linkedUsers
      .flat()
      .filter((user) => user.instructorId !== null && assigned.has(user.instructorId))
      .map((user) => ({
        userId: user.id,
        isActive: user.isActive,
        shiftId: slot.id,
        date: parseDate(slot.date),
        shiftTypeId: slot.shiftTypeId,
        shiftTypeName: type.name,
        sortOrder: type.sortOrder,
      }));
  });
}

/**
 * シフト公開・公開解除に伴う通知のステートメントを組み立てる。
 * 本文とリンクは事前に読み込んだ枠に今回の変更を反映して作る。
 * 呼び出し元が公開状態と配置の更新の後ろに並べ、同じ db.batch で確定させる。
 *
 * @param db - Drizzle クライアント
 * @param scope - 公開・公開解除の対象
 * @returns 実行順に並べた通知のステートメント
 */
export async function buildShiftPublicationNotificationStatements(
  db: Database,
  {
    departmentCode,
    month,
    publishing,
    unpublishing,
    finalSlots = [],
  }: ShiftPublicationNotificationScope,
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
  const [savedAssignments, finalAssignments, existing] = await Promise.all([
    db
      .select({
        userId: users.id,
        isActive: users.isActive,
        shiftId: shifts.id,
        date: shifts.date,
        shiftTypeId: shifts.shiftTypeId,
        shiftTypeName: shiftTypes.name,
        sortOrder: departmentShiftTypes.sortOrder,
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
      ),
    loadFinalAssignments(db, departmentCode, finalSlots),
    unpublishing.length
      ? db
          .select({ id: notifications.id, userId: notifications.userId })
          .from(notifications)
          .where(eq(notifications.replaceKey, replaceKey))
      : [],
  ]);

  // 内容を書き換える枠は保存済みの配置を捨て、保存後の配置に置き換えて日付・表示順に並べる
  const finalSlotIds = new Set(finalSlots.map(({ id }) => id));
  const assignments = [
    ...savedAssignments.filter(({ shiftId }) => !finalSlotIds.has(shiftId)),
    ...finalAssignments,
  ].sort(
    (left, right) =>
      left.date.getTime() - right.date.getTime() ||
      (left.sortOrder ?? Number.MAX_SAFE_INTEGER) - (right.sortOrder ?? Number.MAX_SAFE_INTEGER) ||
      (left.shiftTypeId < right.shiftTypeId ? -1 : left.shiftTypeId > right.shiftTypeId ? 1 : 0),
  );

  const linesByUser = new Map<string, { lines: string[]; actionUrl: string }>();
  const recipients = new Set<string>();
  for (const assignment of assignments) {
    // 公開を維持して内容を変える枠は publishing にも含まれるため、本文に残す
    if (unpublishingIds.has(assignment.shiftId) && !publishingIds.has(assignment.shiftId)) continue;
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
