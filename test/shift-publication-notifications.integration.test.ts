import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { notificationListResponseSchema } from '../src/features/notifications/schema';
import { shiftAttendanceSchema } from '../src/features/shifts/schema';
import app from '../src/index';
import type { UserRole } from '../src/server/auth/jwt';
import { createDb } from '../src/server/db/client';
import {
  departmentShiftTypes,
  instructorAvailabilities,
  instructors,
  notifications,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '../src/server/db/schema';
import { interruptBeforeBatch } from './d1-interrupt';
import { authHeader, seedUserToken } from './fixtures/auth';

const db = createDb(env.DB);
const first = '2027-01-10';
const second = '2027-01-11';
const third = '2027-01-12';
const TITLE = 'シフトが公開されました';

type DateInput = {
  date: string;
  status?: 'DRAFT' | 'PUBLISHED';
  expectedRevision?: number | null;
  expectedShiftId?: string | null;
};

function put(path: string, token: string, body: unknown, d1: D1Database = env.DB) {
  return Promise.resolve(
    app.request(
      `/api/${path}`,
      {
        method: 'PUT',
        ...authHeader(token, { json: true }),
        body: JSON.stringify(body),
      },
      { ...env, DB: d1 },
    ),
  );
}

function get(path: string, token: string) {
  return app.request(`/api/${path}`, authHeader(token), env);
}

async function createInstructor(firstName: string): Promise<string> {
  const [instructor] = await db
    .insert(instructors)
    .values({ lastName: '通知', firstName, status: 'ACTIVE' })
    .returning();
  if (!instructor) throw new Error('インストラクター作成失敗');
  return instructor.id;
}

async function createUser(role: UserRole, instructorId: string | null, isActive = true) {
  const { token, userId } = await seedUserToken({
    role,
    instructorId,
    displayName: role,
    isActive,
    lineUserId: crypto.randomUUID(),
  });
  return { id: userId, token };
}

/**
 * 操作者（担当にもなれる MANAGER）、担当者2人、無効ユーザー、担当外ユーザー、
 * ユーザー未連携のインストラクターを用意する。
 */
async function setup() {
  const [type] = await db.insert(shiftTypes).values({ name: '一般' }).returning();
  if (!type) throw new Error('種別作成失敗');
  // 巻き上げられる関数内では型の絞り込みが効かないため、ID を取り出しておく
  const shiftTypeId = type.id;
  await db.insert(departmentShiftTypes).values([
    { departmentCode: 'ski', shiftTypeId, sortOrder: 1 },
    { departmentCode: 'snowboard', shiftTypeId, sortOrder: 1 },
  ]);
  const instructorIds = {
    operator: await createInstructor('操作者'),
    alice: await createInstructor('担当A'),
    bob: await createInstructor('担当B'),
    inactive: await createInstructor('無効'),
    outsider: await createInstructor('担当外'),
    unlinked: await createInstructor('未連携'),
  };
  const operator = await createUser('MANAGER', instructorIds.operator);
  const alice = await createUser('MEMBER', instructorIds.alice);
  const bob = await createUser('MEMBER', instructorIds.bob);
  const inactive = await createUser('MEMBER', instructorIds.inactive, false);
  const outsider = await createUser('MEMBER', instructorIds.outsider);

  /** 保存済みの枠を担当者付きで直接用意し、枠 ID を返す。 */
  async function seed(
    date: string,
    assigned: string[],
    options: {
      departmentCode?: 'ski' | 'snowboard';
      status?: 'DRAFT' | 'PUBLISHED';
      typeId?: string;
    } = {},
  ): Promise<string> {
    const [shift] = await db
      .insert(shifts)
      .values({
        date: new Date(`${date}T00:00:00Z`),
        departmentCode: options.departmentCode ?? 'ski',
        shiftTypeId: options.typeId ?? shiftTypeId,
        status: options.status ?? 'DRAFT',
      })
      .returning();
    if (!shift) throw new Error('シフト作成失敗');
    for (const instructorId of assigned) {
      await db.insert(shiftAssignments).values({ shiftId: shift.id, instructorId });
    }
    return shift.id;
  }

  /** 公開 API の本文を作る。世代を省略した日は、現在保存されている世代を使う。 */
  async function publication(
    dates: DateInput[],
    status: 'DRAFT' | 'PUBLISHED' = 'PUBLISHED',
    departmentCode: 'ski' | 'snowboard' = 'ski',
    typeId: string = shiftTypeId,
  ) {
    const rows = await db.select().from(shifts);
    return {
      month: '2027-01',
      departmentCode,
      shiftTypeId: typeId,
      status,
      dates: dates.map((item) => ({
        expectedRevision:
          rows.find(
            (row) =>
              row.departmentCode === departmentCode &&
              row.shiftTypeId === typeId &&
              row.date.toISOString().startsWith(item.date),
          )?.revision ?? null,
        ...item,
      })),
    };
  }

  async function publish(
    dates: string[],
    status: 'DRAFT' | 'PUBLISHED' = 'PUBLISHED',
    departmentCode: 'ski' | 'snowboard' = 'ski',
    typeId: string = shiftTypeId,
  ) {
    const body = await publication(
      dates.map((date) => ({ date })),
      status,
      departmentCode,
      typeId,
    );
    return put('shifts/publication', operator.token, body);
  }

  /** 部門に並び順つきで紐づく、一般以外のシフト種別を追加する。 */
  async function addType(
    name: string,
    sortOrder: number,
    departmentCodes: Array<'ski' | 'snowboard'> = ['ski'],
  ): Promise<string> {
    const [added] = await db.insert(shiftTypes).values({ name }).returning();
    if (!added) throw new Error('種別作成失敗');
    await db.insert(departmentShiftTypes).values(
      departmentCodes.map((departmentCode) => ({
        departmentCode,
        shiftTypeId: added.id,
        sortOrder,
      })),
    );
    return added.id;
  }

  return {
    shiftTypeId,
    addType,
    instructorIds,
    operator,
    alice,
    bob,
    inactive,
    outsider,
    seed,
    publication,
    publish,
  };
}

/** 保存されている通知を、宛先とイベントキーの順で読む。 */
function savedNotifications() {
  return db.select().from(notifications).orderBy(notifications.userId, notifications.eventKey);
}

/** 公開操作が変えうる全行（公開状態・更新世代・通知）を読む。 */
async function snapshot() {
  return {
    shifts: await db.select().from(shifts).orderBy(shifts.date, shifts.id),
    assignments: await db
      .select()
      .from(shiftAssignments)
      .orderBy(shiftAssignments.shiftId, shiftAssignments.instructorId),
    notifications: await savedNotifications(),
  };
}

/** 枠 ID と公開後の世代から、期待するイベントキーを作る。 */
function eventKeyOf(slots: Array<[string, number]>): string {
  const sorted = [...slots].sort(([left], [right]) => (left < right ? -1 : 1));
  return `shift-publication:v1:${JSON.stringify(sorted)}`;
}

beforeEach(async () => {
  await db.delete(notifications);
  await db.delete(instructorAvailabilities);
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db.delete(departmentShiftTypes);
  await db.delete(shiftTypes);
  await db.delete(users);
  await db.delete(instructors);
});

const REPLACE_KEY = 'shift-publication:ski:2027-01';

/** 置き換えキーを持たない旧形式の公開通知を直接保存する。 */
async function insertLegacy(
  userId: string,
  overrides: Partial<typeof notifications.$inferInsert> = {},
) {
  const date = '2027-01-05';
  const [row] = await db
    .insert(notifications)
    .values({
      userId,
      title: TITLE,
      body: `${date} / スキー / 一般`,
      actionUrl: `/shifts?date=${date}`,
      eventKey: `shift-publication:v1:${crypto.randomUUID()}`,
      type: 'shift-publication',
      ...overrides,
    })
    .returning();
  if (!row) throw new Error('旧通知作成失敗');
  return row;
}

/** 通知を既読にし、保存済みの行を返す。 */
async function readNotification(id: string, token: string) {
  expect((await put(`notifications/${id}/read`, token, {})).status).toBe(200);
  const row = (await savedNotifications()).find((saved) => saved.id === id);
  if (!row?.readAt) throw new Error('既読化失敗');
  return row;
}

describe('シフト公開の通知', () => {
  it('同部門・同月の公開済み全体を日付順に1件へまとめ、有効な担当ユーザーだけに届ける', async () => {
    const ctx = await setup();
    const { operator, alice, bob, instructorIds } = ctx;
    const firstId = await ctx.seed(first, [
      instructorIds.bob,
      instructorIds.inactive,
      instructorIds.unlinked,
    ]);
    const secondId = await ctx.seed(second, [instructorIds.alice, instructorIds.operator]);
    const thirdId = await ctx.seed(third, [instructorIds.alice, instructorIds.bob]);
    // 公開済みの枠は今回の公開対象でなくても同月の本文に含め、下書きや担当外は含めない
    await ctx.seed('2027-01-13', [instructorIds.alice, instructorIds.outsider], {
      status: 'PUBLISHED',
    });
    await ctx.seed('2027-01-14', [instructorIds.alice]);

    // 要求順を日付の降順にしても、本文・リンク・イベントキーは変わらない
    const response = await ctx.publish([third, second, first]);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changedCount: 3 });
    const saved = await savedNotifications();
    expect(saved.map((row) => row.userId).sort()).toEqual([alice.id, bob.id, operator.id].sort());
    const eventKey = eventKeyOf([
      [firstId, 1],
      [secondId, 1],
      [thirdId, 1],
    ]);
    expect(saved.find((row) => row.userId === alice.id)).toMatchObject({
      title: TITLE,
      body: `${second} / スキー / 一般\n${third} / スキー / 一般\n2027-01-13 / スキー / 一般`,
      actionUrl: `/shifts?date=${second}`,
      eventKey,
      readAt: null,
      type: 'shift-publication',
      replaceKey: REPLACE_KEY,
      expiresAt: null,
    });
    expect(saved.find((row) => row.userId === bob.id)).toMatchObject({
      body: `${first} / スキー / 一般\n${third} / スキー / 一般`,
      actionUrl: `/shifts?date=${first}`,
      eventKey,
    });
    expect(saved.find((row) => row.userId === operator.id)).toMatchObject({
      body: `${second} / スキー / 一般`,
      actionUrl: `/shifts?date=${second}`,
      eventKey,
    });
  });

  it('公開ごとに本人・部門・月で1件へ置き換え、新しい未読として届ける', async () => {
    const ctx = await setup();
    const { alice, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.alice]);
    await ctx.publish([first]);
    const [original] = await savedNotifications();
    if (!original) throw new Error('通知未作成');
    await readNotification(original.id, alice.token);

    await ctx.publish([second]);

    const saved = await savedNotifications();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      body: `${first} / スキー / 一般\n${second} / スキー / 一般`,
      actionUrl: `/shifts?date=${first}`,
      replaceKey: REPLACE_KEY,
      readAt: null,
    });
    expect(saved[0]?.id).not.toBe(original.id);
  });

  it('同じ日の複数種別は、部門内の表示順・種別 ID の順に並べる', async () => {
    const ctx = await setup();
    const { alice, instructorIds } = ctx;
    // 表示順と逆の順に作る。同じ表示順の2種別は種別 ID の昇順になる
    const late = await ctx.addType('午後', 3);
    const tieA = await ctx.addType('夜A', 2);
    const tieB = await ctx.addType('夜B', 2);
    const early = await ctx.addType('朝', 0);
    const tieNames = [
      { id: tieA, name: '夜A' },
      { id: tieB, name: '夜B' },
    ]
      .sort((left, right) => (left.id < right.id ? -1 : 1))
      .map((type) => type.name);
    for (const typeId of [late, tieA, tieB, early, ctx.shiftTypeId]) {
      await ctx.seed(first, [instructorIds.alice], {
        typeId,
        status: 'PUBLISHED',
      });
    }
    await ctx.seed(second, [instructorIds.alice], { typeId: early });

    expect((await ctx.publish([second], 'PUBLISHED', 'ski', early)).status).toBe(200);

    expect(await savedNotifications()).toEqual([
      expect.objectContaining({
        userId: alice.id,
        body: [
          `${first} / スキー / 朝`,
          `${first} / スキー / 一般`,
          `${first} / スキー / ${tieNames[0]}`,
          `${first} / スキー / ${tieNames[1]}`,
          `${first} / スキー / 午後`,
          `${second} / スキー / 朝`,
        ].join('\n'),
        actionUrl: `/shifts?date=${first}`,
      }),
    ]);
  });

  it('他部門・他月の通知とは独立し、互いに置き換えない', async () => {
    const ctx = await setup();
    const { alice, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.alice], {
      departmentCode: 'snowboard',
    });
    const februaryId = await ctx.seed('2027-02-03', [instructorIds.alice]);
    await ctx.publish([first]);
    await ctx.publish([second], 'PUBLISHED', 'snowboard');
    const february = await put('shifts/publication', ctx.operator.token, {
      ...(await ctx.publication([{ date: '2027-02-03' }])),
      month: '2027-02',
    });
    expect(february.status).toBe(200);

    const saved = await savedNotifications();
    expect(saved.every((row) => row.userId === alice.id)).toBe(true);
    expect(saved.map((row) => [row.replaceKey, row.body]).sort()).toEqual([
      ['shift-publication:ski:2027-01', `${first} / スキー / 一般`],
      ['shift-publication:ski:2027-02', '2027-02-03 / スキー / 一般'],
      ['shift-publication:snowboard:2027-01', `${second} / スノーボード / 一般`],
    ]);
    expect(saved.find((row) => row.replaceKey === 'shift-publication:ski:2027-02')?.eventKey).toBe(
      eventKeyOf([[februaryId, 1]]),
    );
  });

  it('担当者がいない公開は、通知を作らずに成功する', async () => {
    const ctx = await setup();
    await ctx.seed(first, []);

    // 保存済みの空枠と、公開時に新しく作る枠
    const response = await ctx.publish([first, second]);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changedCount: 2 });
    expect(await savedNotifications()).toEqual([]);
  });

  it('混在操作では、新しく公開する枠の担当者だけに新規通知を作り、取り消し側の既存通知も最終状態に揃える', async () => {
    const ctx = await setup();
    const { alice, bob, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice, instructorIds.bob], {
      status: 'PUBLISHED',
    });
    const secondId = await ctx.seed(second, [instructorIds.alice]);
    await ctx.seed(third, [instructorIds.bob], { status: 'PUBLISHED' });
    // bob は公開の宛先ではないが、取り消しで本文が変わる既存の通知を持つ
    const bobOld = await insertLegacy(bob.id, {
      eventKey: 'shift-publication:v1:old',
      replaceKey: REPLACE_KEY,
      body: `${first} / スキー / 一般\n${third} / スキー / 一般`,
      actionUrl: `/shifts?date=${first}`,
    });

    const body = await ctx.publication([
      { date: first, status: 'PUBLISHED' },
      { date: second, status: 'PUBLISHED' },
      { date: third, status: 'DRAFT' },
    ]);
    const response = await put('shifts/publication', ctx.operator.token, body);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changedCount: 2 });
    const saved = await savedNotifications();
    expect(saved).toHaveLength(2);
    expect(saved.find((row) => row.userId === alice.id)).toMatchObject({
      body: `${first} / スキー / 一般\n${second} / スキー / 一般`,
      actionUrl: `/shifts?date=${first}`,
      eventKey: eventKeyOf([[secondId, 1]]),
    });
    // bob には新規通知がなく、残りの公開済み枠だけに更新される
    expect(saved.find((row) => row.userId === bob.id)).toEqual({
      ...bobOld,
      body: `${first} / スキー / 一般`,
      actionUrl: `/shifts?date=${first}`,
    });
  });

  it('公開済みの再指定・変更なし・拒否される要求では通知が増えない', async () => {
    const ctx = await setup();
    const { operator, instructorIds, shiftTypeId } = ctx;
    const firstId = await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.bob]);
    expect((await ctx.publish([first])).status).toBe(200);
    const initial = await savedNotifications();
    expect(initial).toHaveLength(1);

    // 変更なし
    const unchanged = await ctx.publish([first]);
    expect(await unchanged.json()).toEqual({ changedCount: 0 });
    // 状態をまとめて揃える操作での公開済みの再指定（枠への書き込みは発生する）
    const restated = await put(
      'shifts/publication',
      operator.token,
      await ctx.publication([{ date: first, status: 'PUBLISHED' }]),
    );
    expect(restated.status).toBe(200);
    expect(await savedNotifications()).toEqual(initial);

    const base = {
      month: '2027-01',
      departmentCode: 'ski',
      shiftTypeId,
      status: 'PUBLISHED',
    };
    // 検証エラー（重複した日付）
    const invalid = await put('shifts/publication', operator.token, {
      ...base,
      dates: [
        { date: second, expectedRevision: 0 },
        { date: second, expectedRevision: 0 },
      ],
    });
    expect(invalid.status).toBe(400);
    // 古い更新世代
    const staleRevision = await put('shifts/publication', operator.token, {
      ...base,
      dates: [{ date: second, expectedRevision: 9 }],
    });
    expect(staleRevision.status).toBe(409);
    // 古い枠 ID
    const staleId = await put('shifts/publication', operator.token, {
      ...base,
      dates: [{ date: second, expectedRevision: 0, expectedShiftId: firstId }],
    });
    expect(staleId.status).toBe(409);
    expect(await savedNotifications()).toEqual(initial);
  });

  it('31枠の一括公開と多人数の宛先でも、全員に同月の全体を1件で届ける', async () => {
    const ctx = await setup();
    const recipientCount = 60;
    const instructorIdList: string[] = [];
    const userIdList: string[] = [];
    for (let index = 0; index < recipientCount; index++) {
      const [instructor] = await db
        .insert(instructors)
        .values({
          lastName: '多人数',
          firstName: `担当${index}`,
          status: 'ACTIVE',
        })
        .returning();
      if (!instructor) throw new Error('インストラクター作成失敗');
      const [user] = await db
        .insert(users)
        .values({
          lineUserId: crypto.randomUUID(),
          displayName: `多人数${index}`,
          instructorId: instructor.id,
        })
        .returning();
      if (!user) throw new Error('ユーザー作成失敗');
      instructorIdList.push(instructor.id);
      userIdList.push(user.id);
    }
    const dates = Array.from(
      { length: 31 },
      (_, index) => `2027-01-${String(index + 1).padStart(2, '0')}`,
    );
    for (const date of dates) {
      const shiftId = await ctx.seed(date, []);
      for (let from = 0; from < instructorIdList.length; from += 20) {
        await db
          .insert(shiftAssignments)
          .values(
            instructorIdList
              .slice(from, from + 20)
              .map((instructorId) => ({ shiftId, instructorId })),
          );
      }
    }

    const response = await ctx.publish(dates);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ changedCount: 31 });
    const saved = await savedNotifications();
    expect(saved).toHaveLength(recipientCount);
    expect(new Set(saved.map((row) => row.userId))).toEqual(new Set(userIdList));
    const expectedBody = dates.map((date) => `${date} / スキー / 一般`).join('\n');
    expect(saved.every((row) => row.body === expectedBody)).toBe(true);
    expect(saved.every((row) => row.actionUrl === '/shifts?date=2027-01-01')).toBe(true);
  });

  it('一部取り消しでは既読を保ったまま更新し、全体を取り消した後の再公開は新しい未読になる', async () => {
    const ctx = await setup();
    const { alice, instructorIds } = ctx;
    const firstId = await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.alice]);
    await ctx.publish([first, second]);
    const [original] = await savedNotifications();
    if (!original) throw new Error('通知未作成');
    const read = await readNotification(original.id, alice.token);

    await ctx.publish([first], 'DRAFT');
    expect(await savedNotifications()).toEqual([
      {
        ...read,
        body: `${second} / スキー / 一般`,
        actionUrl: `/shifts?date=${second}`,
      },
    ]);

    // リンク先は通知を保存した時点ではなく、閲覧時点のシフト状態を返す
    const attendance = async () =>
      shiftAttendanceSchema.parse(
        await (await get(`shifts/attendance?dates=${first}`, alice.token)).json(),
      );
    expect(await attendance()).toEqual([]);
    await ctx.publish([first]);
    expect(await attendance()).toHaveLength(1);

    const saved = await savedNotifications();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      body: `${first} / スキー / 一般\n${second} / スキー / 一般`,
      actionUrl: `/shifts?date=${first}`,
      readAt: null,
    });
    expect(saved[0]?.id).not.toBe(original.id);
    expect(saved[0]?.eventKey).toContain(`["${firstId}",3]`);
    const inbox = notificationListResponseSchema.parse(
      await (await get('notifications/me', alice.token)).json(),
    );
    expect(inbox.unreadCount).toBe(1);
    expect(inbox.items).toHaveLength(1);
  });
});

describe('シフト公開解除の通知', () => {
  it('公開解除だけでは新規通知を作らず、残る本人の本文・リンクだけを更新して既読を保つ', async () => {
    const ctx = await setup();
    const { alice, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice, instructorIds.bob]);
    await ctx.seed(second, [instructorIds.alice]);
    await ctx.seed(third, [instructorIds.alice]);
    await ctx.publish([first, second, third]);
    const aliceRow = (await savedNotifications()).find((row) => row.userId === alice.id);
    if (!aliceRow) throw new Error('通知未作成');
    // 作成日時は過去に固定し、更新で作り直されないことを確かめる
    const createdAt = new Date('2026-12-01T00:00:00Z');
    await db.update(notifications).set({ createdAt }).where(eq(notifications.id, aliceRow.id));
    const read = await readNotification(aliceRow.id, alice.token);

    expect((await ctx.publish([first], 'DRAFT')).status).toBe(200);

    // 残りがない bob の通知は消え、新しい通知は増えない
    expect(await savedNotifications()).toEqual([
      {
        ...read,
        body: `${second} / スキー / 一般\n${third} / スキー / 一般`,
        actionUrl: `/shifts?date=${second}`,
      },
    ]);
  });

  it('全解除すると通知は消え、再公開すると新しい未読通知になる', async () => {
    const ctx = await setup();
    const { alice, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.alice]);
    await ctx.publish([first, second]);
    const [original] = await savedNotifications();
    if (!original) throw new Error('通知未作成');
    await readNotification(original.id, alice.token);

    expect((await ctx.publish([first, second], 'DRAFT')).status).toBe(200);
    expect(await savedNotifications()).toEqual([]);

    expect((await ctx.publish([first, second])).status).toBe(200);
    const saved = await savedNotifications();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      body: `${first} / スキー / 一般\n${second} / スキー / 一般`,
      readAt: null,
    });
    expect(saved[0]?.id).not.toBe(original.id);
  });

  it('他部門の通知は公開解除の影響を受けない', async () => {
    const ctx = await setup();
    const { instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.alice], {
      departmentCode: 'snowboard',
    });
    await ctx.publish([first]);
    await ctx.publish([second], 'PUBLISHED', 'snowboard');
    const before = await savedNotifications();

    expect((await ctx.publish([first], 'DRAFT')).status).toBe(200);

    expect(await savedNotifications()).toEqual(
      before.filter((row) => row.replaceKey !== REPLACE_KEY),
    );
  });
});

describe('旧形式の公開通知', () => {
  it('同じ部門・月で新形式を保存した本人の旧行だけを削除し、特定できない行や無関係な行は残す', async () => {
    const ctx = await setup();
    const { alice, bob, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    const legacy = await insertLegacy(alice.id);
    const kept = [
      await insertLegacy(alice.id, {
        body: '2027-01-05 / スノーボード / 一般',
      }),
      await insertLegacy(alice.id, {
        body: '2027-02-05 / スキー / 一般',
        actionUrl: '/shifts?date=2027-02-05',
      }),
      await insertLegacy(alice.id, { actionUrl: '/shifts?date=2027-01-06' }),
      await insertLegacy(alice.id, { body: 'お知らせ' }),
      await insertLegacy(alice.id, { eventKey: 'other:v1:x' }),
      await insertLegacy(bob.id),
    ];

    expect((await ctx.publish([first])).status).toBe(200);

    const saved = await savedNotifications();
    expect(saved.some((row) => row.id === legacy.id)).toBe(false);
    for (const row of kept) {
      expect(saved.find((candidate) => candidate.id === row.id)).toEqual(row);
    }
    expect(saved.filter((row) => row.replaceKey === REPLACE_KEY)).toHaveLength(1);
  });

  it('元の枠が削除済みでも、本文とリンクから同部門・同月の旧行を特定して削除する', async () => {
    const ctx = await setup();
    const { alice, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    // 旧通知に対応する枠は存在しない（削除済み）
    const legacy = await insertLegacy(alice.id, {
      body: '2027-01-20 / スキー / 一般\n2027-01-21 / スキー / 一般',
      actionUrl: '/shifts?date=2027-01-20',
    });

    expect((await ctx.publish([first])).status).toBe(200);

    expect((await savedNotifications()).some((row) => row.id === legacy.id)).toBe(false);
  });

  it('公開解除で勤務が残らない本人の旧行だけを削除し、勤務が残る旧行は保持する', async () => {
    const ctx = await setup();
    const { alice, bob, instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice, instructorIds.bob], {
      status: 'PUBLISHED',
    });
    await ctx.seed(second, [instructorIds.alice], { status: 'PUBLISHED' });
    const aliceLegacy = await insertLegacy(alice.id);
    const bobLegacy = await insertLegacy(bob.id);
    const otherMonth = await insertLegacy(bob.id, {
      body: '2027-02-05 / スキー / 一般',
      actionUrl: '/shifts?date=2027-02-05',
    });

    expect((await ctx.publish([first], 'DRAFT')).status).toBe(200);

    const saved = await savedNotifications();
    // alice には second の勤務が残るため旧行を保持し、本文は書き換えない
    expect(saved.find((row) => row.id === aliceLegacy.id)).toEqual(aliceLegacy);
    expect(saved.some((row) => row.id === bobLegacy.id)).toBe(false);
    expect(saved.find((row) => row.id === otherMonth.id)).toEqual(otherMonth);
  });
});

describe('公開と通知の原子性', () => {
  it('同じ枠の公開が競合した場合は、成功した公開だけが通知を作る', async () => {
    const ctx = await setup();
    const { operator, instructorIds } = ctx;
    const firstId = await ctx.seed(first, [instructorIds.alice, instructorIds.bob]);
    const body = await ctx.publication([{ date: first }]);
    // 後続の公開が宛先まで読んだ後、書き込む直前に先行の公開を確定させる
    let winnerStatus: number | undefined;
    const interruption = interruptBeforeBatch(env.DB, async () => {
      winnerStatus = (await put('shifts/publication', operator.token, body)).status;
    });

    const loser = await put('shifts/publication', operator.token, body, interruption.db);

    expect(interruption.interruptCount()).toBe(1);
    expect(winnerStatus).toBe(200);
    expect(loser.status).toBe(409);
    const saved = await savedNotifications();
    expect(saved).toHaveLength(2);
    expect(new Set(saved.map((row) => row.eventKey))).toEqual(
      new Set([eventKeyOf([[firstId, 1]])]),
    );
  });

  it('異なる枠の公開が並行しても、後に確定した通知は先に確定した公開分を含める', async () => {
    const ctx = await setup();
    const { operator, alice, instructorIds } = ctx;
    const firstId = await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.alice]);
    const body = await ctx.publication([{ date: first }]);
    const secondBody = await ctx.publication([{ date: second }]);
    // first の公開が宛先を読んだ後・書き込む直前に、second の公開が先に確定する
    const interruption = interruptBeforeBatch(env.DB, async () => {
      expect((await put('shifts/publication', operator.token, secondBody)).status).toBe(200);
    });

    const response = await put('shifts/publication', operator.token, body, interruption.db);

    expect(response.status).toBe(200);
    expect(await savedNotifications()).toEqual([
      expect.objectContaining({
        userId: alice.id,
        body: `${first} / スキー / 一般\n${second} / スキー / 一般`,
        actionUrl: `/shifts?date=${first}`,
        eventKey: eventKeyOf([[firstId, 1]]),
      }),
    ]);
  });

  it('宛先の取得後に担当が変わった場合は、公開も通知もせず409を返す', async () => {
    const ctx = await setup();
    const { operator, instructorIds, shiftTypeId } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    const body = await ctx.publication([{ date: first }]);
    let baseline: Awaited<ReturnType<typeof snapshot>> | undefined;
    const interruption = interruptBeforeBatch(env.DB, async () => {
      const changed = await put('shifts/assignments', operator.token, {
        month: '2027-01',
        departmentCode: 'ski',
        cells: [{ date: first, shiftTypeId, instructorIds: [instructorIds.bob] }],
      });
      expect(changed.status).toBe(200);
      baseline = await snapshot();
    });

    const response = await put('shifts/publication', operator.token, body, interruption.db);

    expect(response.status).toBe(409);
    expect(baseline).toBeDefined();
    expect(await snapshot()).toEqual(baseline);
    expect(await savedNotifications()).toEqual([]);
  });

  it('通知の INSERT に失敗すると、公開状態・更新世代・通知をまとめて元に戻す', async () => {
    const ctx = await setup();
    const { instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice, instructorIds.bob]);
    await ctx.seed(second, [instructorIds.alice], { status: 'PUBLISHED' });
    const body = await ctx.publication([
      { date: first, status: 'PUBLISHED' },
      { date: second, status: 'DRAFT' },
    ]);
    const before = await snapshot();
    // 2件目の通知で失敗させ、成功した1件目も残らないことを確かめる
    await env.DB.prepare(
      `CREATE TRIGGER test_fail_second_notification BEFORE INSERT ON notifications
       WHEN EXISTS (SELECT 1 FROM notifications)
       BEGIN SELECT RAISE(ABORT, 'test_notification_failure'); END`,
    ).run();
    try {
      const response = await put('shifts/publication', ctx.operator.token, body);

      expect(response.status).toBe(500);
      expect(await snapshot()).toEqual(before);
    } finally {
      await env.DB.prepare('DROP TRIGGER test_fail_second_notification').run();
    }
    // 対照: 同じ本文は、失敗要因がなければ公開と通知の両方が確定する
    expect((await put('shifts/publication', ctx.operator.token, body)).status).toBe(200);
    expect(await savedNotifications()).toHaveLength(2);
  });

  it('通知の UPDATE に失敗すると、公開解除・更新世代・通知をまとめて元に戻す', async () => {
    const ctx = await setup();
    const { instructorIds } = ctx;
    await ctx.seed(first, [instructorIds.alice]);
    await ctx.seed(second, [instructorIds.alice]);
    await ctx.publish([first, second]);
    const before = await snapshot();
    await env.DB.prepare(
      `CREATE TRIGGER test_fail_notification_update BEFORE UPDATE ON notifications
       BEGIN SELECT RAISE(ABORT, 'test_notification_update_failure'); END`,
    ).run();
    try {
      const response = await ctx.publish([first], 'DRAFT');

      expect(response.status).toBe(500);
      expect(await snapshot()).toEqual(before);
    } finally {
      await env.DB.prepare('DROP TRIGGER test_fail_notification_update').run();
    }
    // 対照: 失敗要因がなければ公開解除と通知の更新の両方が確定する
    expect((await ctx.publish([first], 'DRAFT')).status).toBe(200);
    expect(await savedNotifications()).toEqual([
      expect.objectContaining({ body: `${second} / スキー / 一般` }),
    ]);
  });
});
