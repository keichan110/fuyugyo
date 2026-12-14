import { and, asc, eq } from 'drizzle-orm';

import { DEPARTMENT_LABELS, departmentCodeSchema } from '@/features/departments/schema';
import { buildNotificationStatements } from '@/features/notifications/api';
import { addDays, JST_OFFSET_MS, parseDate, WEEKDAY_LABELS } from '@/lib/date';
import { scheduleToday } from '@/lib/schedule-date-range';
import type { Database } from '@/server/db/client';
import {
  departmentShiftTypes,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '@/server/db/schema';

/** 1回の batch に載せる通知の上限。 */
const BATCH_SIZE = 50;

/** 部門内に種別の並び順がない枠を、並び順のある枠より後ろにする値。 */
const SORT_ORDER_FALLBACK = Number.MAX_SAFE_INTEGER;

/**
 * 翌日の勤務予定を、担当者本人へアプリ内通知で知らせる（サーバー専用）。
 * スケジューラから日本時間0時台に呼ぶ想定で、予定時刻の JST 暦日から翌日を求める。
 *
 * 宛先は翌日の公開済み枠を担当するインストラクターに紐づく有効なユーザーで、
 * 複数の部門・種別は1件にまとめる。行は部門コード・部門内の種別表示順・種別 ID の順に並べる。
 * イベントキーを対象日にするため、同じ日の再実行では保存済みの通知を変えない。
 * 期限は対象日の翌日 JST 0時で、作成後に公開を解除しても取り消さない。
 *
 * @param db - Drizzle クライアント
 * @param now - 予定時刻
 * @returns 通知の宛先ユーザー数（保存済みの重複分を含む）
 */
export async function runShiftTomorrowNotifications(db: Database, now: Date): Promise<number> {
  const target = addDays(scheduleToday(now), 1);
  const targetDate = parseDate(target);
  const rows = await db
    .select({
      userId: users.id,
      departmentCode: shifts.departmentCode,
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
      and(eq(shifts.date, targetDate), eq(shifts.status, 'PUBLISHED'), eq(users.isActive, true)),
    )
    .orderBy(asc(shifts.departmentCode), asc(shifts.shiftTypeId));

  // 部門コード・部門内の種別表示順・種別 ID の順に並べ、ユーザーごとに行をまとめる
  rows.sort(
    (left, right) =>
      compareText(left.departmentCode, right.departmentCode) ||
      (left.sortOrder ?? SORT_ORDER_FALLBACK) - (right.sortOrder ?? SORT_ORDER_FALLBACK) ||
      compareText(left.shiftTypeId, right.shiftTypeId),
  );
  const linesByUserId = new Map<string, string[]>();
  for (const row of rows) {
    const label = DEPARTMENT_LABELS[departmentCodeSchema.parse(row.departmentCode)];
    const lines = linesByUserId.get(row.userId) ?? [];
    lines.push(`${target} / ${label} / ${row.shiftTypeName}`);
    linesByUserId.set(row.userId, lines);
  }

  // 対象日が終わる JST 0時（対象日の翌日）に一覧から外す
  const expiresAt = new Date(parseDate(addDays(target, 1)).getTime() - JST_OFFSET_MS);
  // 対象日は JST の暦日を UTC 0時で表すため、UTC の各フィールドを使って表示する。
  const weekday = WEEKDAY_LABELS[targetDate.getUTCDay()];
  const title = `${targetDate.getUTCMonth() + 1}/${targetDate.getUTCDate()}（${weekday}）は勤務予定があります`;
  const groups = buildNotificationStatements(
    db,
    [...linesByUserId].map(([userId, lines]) => ({
      type: 'shift-tomorrow' as const,
      userId,
      title,
      body: lines.join('\n'),
      actionUrl: `/shifts?date=${target}`,
      eventKey: `shift-tomorrow:v1:${target}`,
      expiresAt,
    })),
  );
  // 通知ごとの組を50通知ずつ展開して、順に1回の batch にする
  for (let index = 0; index < groups.length; index += BATCH_SIZE) {
    const [first, ...rest] = groups.slice(index, index + BATCH_SIZE).flat();
    if (first) await db.batch([first, ...rest]);
  }
  return linesByUserId.size;
}

/** 文字列を UTF-16 の並びで比較する（ロケールに依存させない）。 */
function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
