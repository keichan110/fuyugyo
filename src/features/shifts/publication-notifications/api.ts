import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';

import { DEPARTMENT_LABELS, type DepartmentCode } from '@/features/departments/schema';
import type { NotificationType } from '@/features/notifications/schema';
import { addDays, lastDateOfMonth, parseDate } from '@/lib/date';
import type { Database } from '@/server/db/client';
import { notifications, shiftAssignments, shifts, users } from '@/server/db/schema';

/** 今回の操作で下書きから公開する保存済みの枠。 */
export type PublishingShift = {
  id: string;
  /** 公開を書き込んだ後の更新世代 */
  revision: number;
};

/** 公開通知の組み立て条件。 */
export type ShiftPublicationNotificationScope = {
  /** 公開操作の部門 */
  departmentCode: DepartmentCode;
  /** 公開操作の対象月（YYYY-MM） */
  month: string;
  /** 今回の操作で下書きから公開する保存済みの枠 */
  publishing: readonly PublishingShift[];
  /** 今回の操作に公開済みから下書きへの実変更が含まれるか */
  unpublishing: boolean;
};

/** 公開通知の件名。 */
const PUBLICATION_TITLE = 'シフトが公開されました';

/** 部門内に種別の並び順がない枠を、並び順のある枠より後ろにするための値。 */
const SORT_ORDER_FALLBACK = 2147483647;

/** 通知を置き換える単位。本人の部門・月ごとに1件へまとめる。 */
function buildReplaceKey(departmentCode: DepartmentCode, month: string): string {
  return `shift-publication:${departmentCode}:${month}`;
}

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

/** 対象月の範囲（月初以上・翌月初未満）を、枠の日付と同じ epoch 秒で返す。 */
function monthRange(month: string): { from: number; to: number } {
  return {
    from: parseDate(`${month}-01`).getTime() / 1000,
    to: parseDate(addDays(lastDateOfMonth(month), 1)).getTime() / 1000,
  };
}

/**
 * 指定ユーザーの、同部門・同月の公開済み担当枠を種別・並び順つきで引く FROM〜WHERE 句。
 * 公開の書き込みより後ろの batch 内で評価するため、同じ操作で公開した枠も含む。
 *
 * @param userId - ユーザー ID を表す SQL（束縛値、または外側の行の列）
 */
function publishedAssignmentsOf(userId: SQL, scope: ShiftPublicationNotificationScope): SQL {
  const { from, to } = monthRange(scope.month);
  return sql`FROM shifts s
    JOIN shift_assignments sa ON sa.shift_id = s.id
    JOIN users u ON u.instructor_id = sa.instructor_id
    JOIN shift_types st ON st.id = s.shift_type_id
    LEFT JOIN department_shift_types dst
      ON dst.department_code = s.department_code AND dst.shift_type_id = s.shift_type_id
    WHERE u.id = ${userId}
      AND s.status = 'PUBLISHED'
      AND s.department_code = ${scope.departmentCode}
      AND s.date >= ${from} AND s.date < ${to}`;
}

/** 本文・リンクの並び順。日付・部門内の種別表示順・種別 ID の順に固定する。 */
const AGGREGATE_WINDOW = sql.raw(`WINDOW w AS (
  ORDER BY s.date, COALESCE(dst.sort_order, ${SORT_ORDER_FALLBACK}), s.shift_type_id
  ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)`);

/** 公開済み担当枠を1行ずつ「日付 / 部門 / 種別」にして、並び順どおり改行でつないだ本文の副問い合わせ。 */
function bodyOf(userId: SQL, scope: ShiftPublicationNotificationScope): SQL {
  const separator = ` / ${DEPARTMENT_LABELS[scope.departmentCode]} / `;
  // 全行のフレームを持つウィンドウ関数で、どの行でも同じ集約結果になる。先頭の1行だけ取り出す
  return sql`(SELECT group_concat(strftime('%Y-%m-%d', s.date, 'unixepoch') || ${separator} || st.name, char(10)) OVER w
    ${publishedAssignmentsOf(userId, scope)}
    ${AGGREGATE_WINDOW} LIMIT 1)`;
}

/** 本文先頭の日付（最初の公開済み担当日）へのリンクの副問い合わせ。 */
function linkOf(userId: SQL, scope: ShiftPublicationNotificationScope): SQL {
  return sql`(SELECT '/shifts?date=' || first_value(strftime('%Y-%m-%d', s.date, 'unixepoch')) OVER w
    ${publishedAssignmentsOf(userId, scope)}
    ${AGGREGATE_WINDOW} LIMIT 1)`;
}

/** 同部門・同月の公開済み担当枠が1件以上あるかの条件。 */
function hasPublishedAssignment(userId: SQL, scope: ShiftPublicationNotificationScope): SQL {
  return sql`EXISTS (SELECT 1 ${publishedAssignmentsOf(userId, scope)})`;
}

/**
 * 通知の置き換えキーを持たない旧形式の公開通知で、同部門・同月のものを指す条件。
 * 本文先頭が `YYYY-MM-DD / 部門 / ` で、リンクが同じ日付を指す行だけを対象にし、
 * 元の枠が削除済みでも本文とリンクから部門・月を特定する。
 */
function legacyPublicationOf(scope: ShiftPublicationNotificationScope): SQL {
  const separator = ` / ${DEPARTMENT_LABELS[scope.departmentCode]} / `;
  return sql`(notifications.type = 'shift-publication'
    AND notifications.replace_key IS NULL
    AND notifications.event_key LIKE 'shift-publication:v1:%'
    AND substr(notifications.body, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND substr(notifications.body, 1, 7) = ${scope.month}
    AND substr(notifications.body, 11, ${Array.from(separator).length}) = ${separator}
    AND notifications.action_url = '/shifts?date=' || substr(notifications.body, 1, 10))`;
}

/** 今回公開する枠を担当する、有効なユーザーを取得する。 */
async function loadRecipientIds(
  db: Database,
  publishing: readonly PublishingShift[],
): Promise<string[]> {
  // 1回の公開は最大31枠のため、D1 のバインドパラメータ上限には達しない
  const rows = await db
    .selectDistinct({ userId: users.id })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .innerJoin(users, eq(users.instructorId, shiftAssignments.instructorId))
    .where(
      and(
        inArray(
          shifts.id,
          publishing.map((shift) => shift.id),
        ),
        eq(users.isActive, true),
      ),
    );
  return rows.map((row) => row.userId);
}

/**
 * シフト公開・公開解除に伴う通知の SQL 文を組み立てる（サーバー専用）。ここでは実行しないため、
 * 呼び出し元が公開の書き込みより後ろに並べ、同じ `db.batch` でまとめて確定させる。
 * 本文・リンクは公開後の DB 状態から SQL で組み立てるため、並行する別の公開操作の結果も反映される。
 *
 * 公開: 今回公開した枠を担当する有効なユーザーごとに、同部門・同月の公開済み担当枠すべてを
 * 1件の通知（置き換えキーは `shift-publication:{部門}:{YYYY-MM}`）にまとめて保存し、同じ置き換えキーの
 * 別イベントの通知と、同部門・同月の旧形式の公開通知を削除する。宛先は batch 前に取得し、
 * 有効状態と担当は INSERT 時にも照合する。担当の変更は呼び出し元の更新世代の検証で検出する。
 *
 * 公開解除: 同じ置き換えキーの通知を最終状態に揃える。公開済みの担当枠が残る本人は本文・リンクだけを
 * 更新して既読状態を保ち、残らない本人の通知と旧形式の通知は削除する。新規の通知は作らない。
 *
 * @param db - Drizzle クライアント
 * @param scope - 部門・対象月・今回公開する枠・公開解除の有無
 * @returns 実行順に並べた SQL 文。通知に影響する操作がなければ空配列
 */
export async function buildShiftPublicationNotificationStatements(
  db: Database,
  scope: ShiftPublicationNotificationScope,
): Promise<BatchItem<'sqlite'>[]> {
  const { departmentCode, month, publishing, unpublishing } = scope;
  const replaceKey = buildReplaceKey(departmentCode, month);
  const statements: BatchItem<'sqlite'>[] = [];

  if (publishing.length > 0) {
    const eventKey = buildEventKey(publishing);
    const publishingIds = JSON.stringify(publishing.map((shift) => shift.id));
    const recipientIds = await loadRecipientIds(db, publishing);
    for (const recipientId of recipientIds) {
      const userId = sql`${recipientId}`;
      statements.push(
        db
          .insert(notifications)
          .select(
            // 宛先が今も有効で今回の枠を担当しているときだけ1行を返す、値をバインドした SELECT を元に INSERT する
            db
              .select({
                id: sql<string>`${crypto.randomUUID()}`.as('id'),
                userId: sql<string>`${recipientId}`.as('user_id'),
                title: sql<string>`${PUBLICATION_TITLE}`.as('title'),
                body: sql<string>`${bodyOf(userId, scope)}`.as('body'),
                actionUrl: sql<string>`${linkOf(userId, scope)}`.as('action_url'),
                eventKey: sql<string>`${eventKey}`.as('event_key'),
                createdAt: sql<Date>`unixepoch()`.as('created_at'),
                readAt: sql<Date | null>`NULL`.as('read_at'),
                type: sql<NotificationType>`'shift-publication'`.as('type'),
                replaceKey: sql<string>`${replaceKey}`.as('replace_key'),
                expiresAt: sql<Date | null>`NULL`.as('expires_at'),
              })
              // FROM 句のない SELECT は組み立てられないため、1行だけの派生表を元にする
              .from(sql`(SELECT 1)`)
              .where(
                sql`EXISTS (
                  SELECT 1 FROM users u
                  JOIN shift_assignments sa ON sa.instructor_id = u.instructor_id
                  WHERE u.id = ${recipientId} AND u.is_active = 1
                    AND sa.shift_id IN (SELECT value FROM json_each(${publishingIds}))
                )`,
              ),
          )
          .onConflictDoNothing({ target: [notifications.userId, notifications.eventKey] }),
      );
    }
    if (recipientIds.length > 0) {
      // このイベントが保存された本人だけを対象に、別イベントの通知と旧形式の通知を消す
      statements.push(
        db.delete(notifications).where(
          sql`EXISTS (
            SELECT 1 FROM notifications saved
            WHERE saved.user_id = notifications.user_id AND saved.event_key = ${eventKey}
          )
          AND (
            (notifications.replace_key = ${replaceKey} AND notifications.event_key <> ${eventKey})
            OR ${legacyPublicationOf(scope)}
          )`,
        ),
      );
    }
  }

  if (unpublishing) {
    const owner = sql.raw('notifications.user_id');
    statements.push(
      // 公開済みの担当枠が残る本人は、ID・イベントキー・作成日時・既読日時を保ったまま内容だけ再計算する
      db
        .update(notifications)
        .set({ body: bodyOf(owner, scope), actionUrl: linkOf(owner, scope) })
        .where(
          sql`notifications.type = 'shift-publication'
            AND notifications.replace_key = ${replaceKey}
            AND ${hasPublishedAssignment(owner, scope)}`,
        ),
      // 残らない本人の通知と、勤務が残らない旧形式の通知は消す
      db.delete(notifications).where(
        sql`notifications.type = 'shift-publication'
          AND (notifications.replace_key = ${replaceKey} OR ${legacyPublicationOf(scope)})
          AND NOT ${hasPublishedAssignment(owner, scope)}`,
      ),
    );
  }

  return statements;
}
