import { createClient } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';

import { getLocalD1Path } from '../../scripts/lib/get-local-d1-path.ts';
import { scheduleToday } from '../../src/lib/schedule-date-range.ts';
import { departmentShiftTypes, shiftAssignments, shifts } from '../../src/server/db/schema.ts';
import { E2E_PERSIST_DIR } from '../env.ts';
import { E2E_LINKED_INSTRUCTOR_IDS } from './users.ts';

/** 公開リンクの E2E 専用の設定値。開発サーバーと本番ビルドの両方の準備で Worker に渡す */
export const E2E_POSTINGS_VARS = {
  POSTINGS_LINK_SECRET: 'e2e-dummy-postings-link-secret',
  POSTINGS_PDF_FIXTURE: '1',
};

const SHIFT_ID = '00000000-0000-4000-8000-a57400000001';

/**
 * 発行対象になるように、今シーズン（サーバーの当日）の公開済みスキーの枠を用意する。
 *
 * @returns 他のテストへ影響しないよう、用意した枠を削除する関数
 */
export async function seedPostingShift(): Promise<() => Promise<void>> {
  const client = createClient({ url: `file:${getLocalD1Path(E2E_PERSIST_DIR)}` });
  const db = drizzle(client);
  const remove = async () => {
    await db.delete(shiftAssignments).where(eq(shiftAssignments.shiftId, SHIFT_ID));
    await db.delete(shifts).where(eq(shifts.id, SHIFT_ID));
  };
  const date = new Date(`${scheduleToday()}T00:00:00Z`);
  const [frame] = await db
    .select({ shiftTypeId: departmentShiftTypes.shiftTypeId })
    .from(departmentShiftTypes)
    .where(eq(departmentShiftTypes.departmentCode, 'ski'))
    .limit(1);
  if (!frame) throw new Error('E2E のスキーのシフト種別が未投入です');
  await remove();
  await db.batch([
    db.insert(shifts).values({
      id: SHIFT_ID,
      date,
      departmentCode: 'ski',
      shiftTypeId: frame.shiftTypeId,
      status: 'PUBLISHED',
    }),
    db
      .insert(shiftAssignments)
      .values({ shiftId: SHIFT_ID, instructorId: E2E_LINKED_INSTRUCTOR_IDS.member }),
  ]);
  return async () => {
    await remove();
    client.close();
  };
}
