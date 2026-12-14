import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { runShiftTomorrowNotifications } from '../src/features/shifts/tomorrow-notifications/api';
import { createDb } from '../src/server/db/client';
import {
  departmentShiftTypes,
  instructors,
  notifications,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '../src/server/db/schema';

const db = createDb(env.DB);
/** JST 2027-01-01 0:23。翌日（対象日）は 2027-01-02 */
const NOW = new Date('2026-12-31T15:23:00Z');
const TARGET = '2027-01-02';

async function createInstructor(firstName: string): Promise<string> {
  const [instructor] = await db
    .insert(instructors)
    .values({ lastName: '翌日', firstName, status: 'ACTIVE' })
    .returning();
  if (!instructor) throw new Error('インストラクター作成失敗');
  return instructor.id;
}

async function createUser(instructorId: string | null, isActive = true): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({
      lineUserId: crypto.randomUUID(),
      displayName: '翌日利用者',
      instructorId,
      isActive,
    })
    .returning();
  if (!user) throw new Error('ユーザー作成失敗');
  return user.id;
}

async function createType(
  name: string,
  placements: Array<{ departmentCode: 'ski' | 'snowboard'; sortOrder: number }>,
): Promise<string> {
  const [type] = await db.insert(shiftTypes).values({ name }).returning();
  if (!type) throw new Error('種別作成失敗');
  await db
    .insert(departmentShiftTypes)
    .values(placements.map((placement) => ({ ...placement, shiftTypeId: type.id })));
  return type.id;
}

/** 枠を担当者付きで直接用意し、枠 ID を返す。 */
async function seedShift(
  date: string,
  departmentCode: 'ski' | 'snowboard',
  shiftTypeId: string,
  assigned: string[],
  status: 'DRAFT' | 'PUBLISHED' = 'PUBLISHED',
): Promise<string> {
  const [shift] = await db
    .insert(shifts)
    .values({ date: new Date(`${date}T00:00:00Z`), departmentCode, shiftTypeId, status })
    .returning();
  if (!shift) throw new Error('シフト作成失敗');
  for (const instructorId of assigned) {
    await db.insert(shiftAssignments).values({ shiftId: shift.id, instructorId });
  }
  return shift.id;
}

function savedNotifications() {
  return db.select().from(notifications).orderBy(notifications.userId);
}

beforeEach(async () => {
  await db.delete(notifications);
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db.delete(departmentShiftTypes);
  await db.delete(shiftTypes);
  await db.delete(users);
  await db.delete(instructors);
});

describe('翌日の勤務予定の通知', () => {
  it('複数の部門・種別を1件にまとめ、部門コード・種別表示順・種別 ID の順に並べる', async () => {
    const aliceInstructor = await createInstructor('A');
    const aliceId = await createUser(aliceInstructor);
    // 表示順と逆の順に作る。同じ表示順の2種別は種別 ID の昇順になる
    const skiLate = await createType('午後', [
      { departmentCode: 'ski', sortOrder: 3 },
      { departmentCode: 'snowboard', sortOrder: 1 },
    ]);
    const tieA = await createType('夜A', [{ departmentCode: 'ski', sortOrder: 2 }]);
    const tieB = await createType('夜B', [{ departmentCode: 'ski', sortOrder: 2 }]);
    const skiEarly = await createType('朝', [{ departmentCode: 'ski', sortOrder: 0 }]);
    const tieNames = [
      { id: tieA, name: '夜A' },
      { id: tieB, name: '夜B' },
    ]
      .sort((left, right) => (left.id < right.id ? -1 : 1))
      .map((type) => type.name);
    // スノーボードを先に作り、部門コード順（ski → snowboard）に並ぶことも確かめる
    await seedShift(TARGET, 'snowboard', skiLate, [aliceInstructor]);
    for (const typeId of [skiLate, tieA, tieB, skiEarly]) {
      await seedShift(TARGET, 'ski', typeId, [aliceInstructor]);
    }

    expect(await runShiftTomorrowNotifications(db, NOW)).toBe(1);

    expect(await savedNotifications()).toEqual([
      expect.objectContaining({
        userId: aliceId,
        body: [
          `${TARGET} / スキー / 朝`,
          `${TARGET} / スキー / ${tieNames[0]}`,
          `${TARGET} / スキー / ${tieNames[1]}`,
          `${TARGET} / スキー / 午後`,
          `${TARGET} / スノーボード / 午後`,
        ].join('\n'),
      }),
    ]);
  });

  it('件名・リンク・種類・イベントキー・期限を設定し、置き換えキーは持たない', async () => {
    const instructorId = await createInstructor('A');
    const userId = await createUser(instructorId);
    const typeId = await createType('一般', [{ departmentCode: 'ski', sortOrder: 1 }]);
    await seedShift(TARGET, 'ski', typeId, [instructorId]);

    await runShiftTomorrowNotifications(db, NOW);

    const [saved] = await savedNotifications();
    expect(saved).toMatchObject({
      userId,
      type: 'shift-tomorrow',
      title: '1/2（土）は勤務予定があります',
      body: `${TARGET} / スキー / 一般`,
      actionUrl: `/shifts?date=${TARGET}`,
      eventKey: `shift-tomorrow:v1:${TARGET}`,
      replaceKey: null,
      readAt: null,
    });
    // 期限は対象日の翌日 JST 0時（UTC では対象日の 15:00）
    expect(saved?.expiresAt).toEqual(new Date('2027-01-03T00:00:00+09:00'));
    expect(saved?.expiresAt?.toISOString()).toBe('2027-01-02T15:00:00.000Z');
  });

  it('下書き・別日・無効・未紐付け・勤務なしを除外する', async () => {
    const typeId = await createType('一般', [{ departmentCode: 'ski', sortOrder: 1 }]);
    const target = await createInstructor('対象');
    const targetUser = await createUser(target);
    const draft = await createInstructor('下書き');
    await createUser(draft);
    const otherDay = await createInstructor('別日');
    await createUser(otherDay);
    const inactive = await createInstructor('無効');
    await createUser(inactive, false);
    const unlinked = await createInstructor('未紐付け');
    const noShift = await createInstructor('勤務なし');
    await createUser(noShift);
    await createUser(null);
    await seedShift(TARGET, 'ski', typeId, [target, inactive, unlinked]);
    await seedShift(TARGET, 'snowboard', typeId, [draft], 'DRAFT');
    await seedShift('2027-01-01', 'ski', typeId, [otherDay]);
    await seedShift('2027-01-03', 'ski', typeId, [otherDay]);

    expect(await runShiftTomorrowNotifications(db, NOW)).toBe(1);

    expect((await savedNotifications()).map((row) => row.userId)).toEqual([targetUser]);
  });

  it.each([
    ['月末', new Date('2027-01-30T15:23:00Z'), '2027-02-01', '2/1（月）'],
    ['年末', new Date('2026-12-30T15:23:00Z'), '2027-01-01', '1/1（金）'],
    ['うるう日', new Date('2028-02-27T15:23:00Z'), '2028-02-29', '2/29（火）'],
  ])('JST の暦日から翌日を求める（%s）', async (_name, now, target, label) => {
    const instructorId = await createInstructor('A');
    await createUser(instructorId);
    const typeId = await createType('一般', [{ departmentCode: 'ski', sortOrder: 1 }]);
    await seedShift(target, 'ski', typeId, [instructorId]);

    await runShiftTomorrowNotifications(db, now);

    expect(await savedNotifications()).toEqual([
      expect.objectContaining({
        title: `${label}は勤務予定があります`,
        actionUrl: `/shifts?date=${target}`,
        eventKey: `shift-tomorrow:v1:${target}`,
      }),
    ]);
  });

  it('同じイベントの再実行では件数を増やさず、保存済みの本文と既読を保つ', async () => {
    const instructorId = await createInstructor('A');
    const userId = await createUser(instructorId);
    const typeId = await createType('一般', [{ departmentCode: 'ski', sortOrder: 1 }]);
    await seedShift(TARGET, 'ski', typeId, [instructorId]);
    await runShiftTomorrowNotifications(db, NOW);
    const readAt = new Date('2027-01-01T01:00:00Z');
    await db.update(notifications).set({ readAt }).where(eq(notifications.userId, userId));
    const before = await savedNotifications();
    // 再実行までに種別が増えても、保存済みの通知は書き換えない
    const nightTypeId = await createType('夜', [{ departmentCode: 'ski', sortOrder: 2 }]);
    await seedShift(TARGET, 'ski', nightTypeId, [instructorId]);

    await runShiftTomorrowNotifications(db, NOW);

    expect(await savedNotifications()).toEqual(before);
    expect(before).toHaveLength(1);
    expect(before[0]?.readAt).toEqual(readAt);
  });

  it('作成後に公開を解除しても、保存済みの通知は取り消さない', async () => {
    const instructorId = await createInstructor('A');
    await createUser(instructorId);
    const typeId = await createType('一般', [{ departmentCode: 'ski', sortOrder: 1 }]);
    const shiftId = await seedShift(TARGET, 'ski', typeId, [instructorId]);
    await runShiftTomorrowNotifications(db, NOW);
    const before = await savedNotifications();

    await db.update(shifts).set({ status: 'DRAFT' }).where(eq(shifts.id, shiftId));
    await runShiftTomorrowNotifications(db, NOW);

    expect(await savedNotifications()).toEqual(before);
  });

  it('50件を超える宛先も、全員に1件ずつ保存する', async () => {
    const typeId = await createType('一般', [{ departmentCode: 'ski', sortOrder: 1 }]);
    const shiftId = await seedShift(TARGET, 'ski', typeId, []);
    const userIds: string[] = [];
    for (let index = 0; index < 120; index++) {
      const instructorId = await createInstructor(`多人数${index}`);
      userIds.push(await createUser(instructorId));
      await db.insert(shiftAssignments).values({ shiftId, instructorId });
    }

    expect(await runShiftTomorrowNotifications(db, NOW)).toBe(120);

    const saved = await savedNotifications();
    expect(saved).toHaveLength(120);
    expect(new Set(saved.map((row) => row.userId))).toEqual(new Set(userIds));
  });
});
