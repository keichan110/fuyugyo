import { and, asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';

import { activeDepartmentMember } from '@/features/availabilities/answer-status/api';
import { departmentCodeSchema, type DepartmentCode } from '@/features/departments/schema';
import { buildNotificationStatements } from '@/features/notifications/api';
import { formatDate, parseDate } from '@/lib/date';
import { scheduleToday } from '@/lib/schedule-date-range';
import { createDb, type Database } from '@/server/db/client';
import {
  availabilityRequests,
  certifications,
  instructorCertifications,
  instructors,
  notifications,
  users,
} from '@/server/db/schema';
import { requireAuth, requireRole, type AuthVariables } from '@/server/middleware/auth';
import type { Env } from '@/server/types';

import {
  availabilityRequestReplaceKey,
  buildAvailabilityRequestNotification,
} from './notifications';
import { isRequestEnded } from './request-dates';
import {
  availabilityRequestQuerySchema,
  saveAvailabilityRequestSchema,
  type AvailabilityRequest,
} from './schema';

/** 保存済みの行（日付は UTC 0時）を API の表現に直す。 */
function toResponse(row: typeof availabilityRequests.$inferSelect): AvailabilityRequest {
  return {
    id: row.id,
    departmentCode: departmentCodeSchema.parse(row.departmentCode),
    startDate: formatDate(row.startDate),
    endDate: formatDate(row.endDate),
    deadlineDate: formatDate(row.deadlineDate),
  };
}

/**
 * 部門の回答依頼の通知先ユーザーを返す。在籍中で部門の資格を持ち、有効なユーザーに紐づく
 * インストラクターが対象で、回答済みかどうかは問わない。複数資格でも1ユーザー1件にまとめる。
 */
async function loadNotificationRecipients(
  db: Database,
  departmentCode: DepartmentCode,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: users.id })
    .from(users)
    .innerJoin(instructors, eq(instructors.id, users.instructorId))
    .innerJoin(instructorCertifications, eq(instructorCertifications.instructorId, instructors.id))
    .innerJoin(certifications, eq(certifications.id, instructorCertifications.certificationId))
    .where(and(eq(users.isActive, true), activeDepartmentMember(departmentCode)));
  return rows.map((row) => row.userId);
}

/**
 * 部門別のシフト希望の回答依頼を扱う Hono ルート。管理系は MANAGER 以上、本人向けの `/me` はロール不問。
 * 部門ごとに最大1件で、設定は上書きのたびに新しい ID を採番する。
 */
export const availabilityRequestsRoute = new Hono<{ Bindings: Env; Variables: AuthVariables }>()
  /**
   * 本人が対象の部門の回答依頼を部門コード順に返す（ロール不問）。
   * 日本時間で対象終了日の翌日以降の依頼は含めない。
   * 認証済み userId から、有効なユーザー・連携中の ACTIVE インストラクター・部門資格をたどる。
   * 未連携・対象外なら空配列。対象を指定するクエリは解釈しない。
   */
  .get('/me', requireAuth, async (c) => {
    const db = createDb(c.env.DB);
    // 複数資格で同じ部門が重複しないよう distinct で1部門1件にまとめる
    const rows = await db
      .selectDistinct({
        departmentCode: availabilityRequests.departmentCode,
        startDate: availabilityRequests.startDate,
        endDate: availabilityRequests.endDate,
        deadlineDate: availabilityRequests.deadlineDate,
      })
      .from(users)
      .innerJoin(instructors, eq(instructors.id, users.instructorId))
      .innerJoin(
        instructorCertifications,
        eq(instructorCertifications.instructorId, instructors.id),
      )
      .innerJoin(certifications, eq(certifications.id, instructorCertifications.certificationId))
      .innerJoin(
        availabilityRequests,
        eq(availabilityRequests.departmentCode, certifications.departmentCode),
      )
      .where(
        and(
          eq(users.id, c.get('user').userId),
          eq(users.isActive, true),
          activeDepartmentMember(availabilityRequests.departmentCode),
        ),
      )
      .orderBy(asc(availabilityRequests.departmentCode));
    const today = scheduleToday();
    return c.json(
      rows
        .map((row) => ({
          departmentCode: departmentCodeSchema.parse(row.departmentCode),
          startDate: formatDate(row.startDate),
          endDate: formatDate(row.endDate),
          deadlineDate: formatDate(row.deadlineDate),
        }))
        .filter((request) => !isRequestEnded(request.endDate, today)),
    );
  })
  /** 部門の回答依頼を返す。未設定、または日本時間で対象終了日を過ぎていれば null。 */
  .get('/', requireAuth, requireRole('MANAGER'), async (c) => {
    const query = availabilityRequestQuerySchema.safeParse({
      departmentCode: c.req.query('departmentCode'),
    });
    if (!query.success) {
      throw new HTTPException(400, { message: 'departmentCode を正しく指定してください' });
    }
    const db = createDb(c.env.DB);
    const [row] = await db
      .select()
      .from(availabilityRequests)
      .where(eq(availabilityRequests.departmentCode, query.data.departmentCode));
    const request = row ? toResponse(row) : null;
    return c.json({
      request: request && !isRequestEnded(request.endDate, scheduleToday()) ? request : null,
    });
  })
  /** 部門の回答依頼を設定する。既存があれば新しい ID で原子的に上書きする。 */
  .put(
    '/',
    requireAuth,
    requireRole('MANAGER'),
    validator('json', (value, c) => {
      const parsed = saveAvailabilityRequestSchema.safeParse(value);
      if (!parsed.success) return c.json({ message: parsed.error.issues[0]?.message }, 400);
      return parsed.data;
    }),
    async (c) => {
      const input = c.req.valid('json');
      const db = createDb(c.env.DB);
      const values = {
        startDate: parseDate(input.startDate),
        endDate: parseDate(input.endDate),
        deadlineDate: parseDate(input.deadlineDate),
      };
      // 再依頼は別の出来事として催促を判定するため、更新でも ID を採番し直す。
      // 作成通知のイベントキーにも同じ ID を使う
      const requestId = crypto.randomUUID();
      const recipients = await loadNotificationRecipients(db, input.departmentCode);
      // 依頼の保存・旧通知の削除・新しい作成通知の保存を1回の batch で確定させ、通知の失敗時は依頼も残さない
      const [upsert, deleteOld, ...notificationStatements] = [
        db
          .insert(availabilityRequests)
          .values({ id: requestId, departmentCode: input.departmentCode, ...values })
          .onConflictDoUpdate({
            target: availabilityRequests.departmentCode,
            set: { id: requestId, ...values, updatedAt: new Date() },
          })
          .returning(),
        // 資格や在籍の変更で宛先から外れた旧宛先の通知も含め、部門の通知を全ユーザー分消す
        db
          .delete(notifications)
          .where(eq(notifications.replaceKey, availabilityRequestReplaceKey(input.departmentCode))),
        ...buildNotificationStatements(
          db,
          recipients.map((userId) =>
            buildAvailabilityRequestNotification(
              {
                requestId,
                departmentCode: input.departmentCode,
                startDate: input.startDate,
                endDate: input.endDate,
                deadlineDate: input.deadlineDate,
              },
              'created',
              userId,
            ),
          ),
        ).flat(),
      ];
      const [saved] = (await db.batch([upsert, deleteOld, ...notificationStatements]))[0];
      if (!saved) throw new HTTPException(500, { message: '回答依頼の保存に失敗しました' });
      return c.json({ request: toResponse(saved) });
    },
  )
  /** 部門の回答依頼を取り下げる。未設定でも成功とし、削除の有無を返す。 */
  .delete('/', requireAuth, requireRole('MANAGER'), async (c) => {
    const query = availabilityRequestQuerySchema.safeParse({
      departmentCode: c.req.query('departmentCode'),
    });
    if (!query.success) {
      throw new HTTPException(400, { message: 'departmentCode を正しく指定してください' });
    }
    const db = createDb(c.env.DB);
    // 依頼の取り下げと、部門の全ユーザー分の通知の削除を同時に確定させる。
    // 宛先は事前に取得せず、置き換えキーだけで対象を決める（再試行でも消えた状態を保つ）
    const [deleted] = await db.batch([
      db
        .delete(availabilityRequests)
        .where(eq(availabilityRequests.departmentCode, query.data.departmentCode))
        .returning({ id: availabilityRequests.id }),
      db
        .delete(notifications)
        .where(
          eq(notifications.replaceKey, availabilityRequestReplaceKey(query.data.departmentCode)),
        ),
    ]);
    return c.json({ deleted: deleted.length > 0 });
  });
