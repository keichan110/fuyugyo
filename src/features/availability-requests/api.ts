import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';

import { departmentCodeSchema } from '@/features/departments/schema';
import { createDb } from '@/server/db/client';
import { availabilityRequests } from '@/server/db/schema';
import { requireAuth, requireRole, type AuthVariables } from '@/server/middleware/auth';
import type { Env } from '@/server/types';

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
    startDate: row.startDate.toISOString().slice(0, 10),
    endDate: row.endDate.toISOString().slice(0, 10),
    deadlineDate: row.deadlineDate.toISOString().slice(0, 10),
  };
}

/** 日付文字列を UTC 0時の Date にする。 */
function toDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

/**
 * 部門別のシフト希望の回答依頼を管理する Hono ルート（MANAGER 以上）。
 * 部門ごとに最大1件で、設定は上書きのたびに新しい ID を採番する。
 */
export const availabilityRequestsRoute = new Hono<{ Bindings: Env; Variables: AuthVariables }>()
  /** 部門の回答依頼を返す。未設定なら null。 */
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
    return c.json({ request: row ? toResponse(row) : null });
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
        startDate: toDate(input.startDate),
        endDate: toDate(input.endDate),
        deadlineDate: toDate(input.deadlineDate),
      };
      // 再依頼は別の出来事として催促を判定するため、更新でも ID を採番し直す
      const [saved] = await db
        .insert(availabilityRequests)
        .values({ departmentCode: input.departmentCode, ...values })
        .onConflictDoUpdate({
          target: availabilityRequests.departmentCode,
          set: { id: crypto.randomUUID(), ...values, updatedAt: new Date() },
        })
        .returning();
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
    const deleted = await db
      .delete(availabilityRequests)
      .where(eq(availabilityRequests.departmentCode, query.data.departmentCode))
      .returning({ id: availabilityRequests.id });
    return c.json({ deleted: deleted.length > 0 });
  });
