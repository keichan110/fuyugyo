import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAvailabilityRequestNotification } from '../src/features/availability-requests/notifications';
import {
  buildReminderInserts,
  runAvailabilityReminders,
} from '../src/features/availability-requests/reminders/api';
import {
  availabilityRequestResponseSchema,
  myAvailabilityRequestsResponseSchema,
  saveAvailabilityRequestSchema,
} from '../src/features/availability-requests/schema';
import type { DepartmentCode } from '../src/features/departments/schema';
import { notificationListResponseSchema } from '../src/features/notifications/schema';
import app from '../src/index';
import { signJwt } from '../src/server/auth/jwt';
import { createDb } from '../src/server/db/client';
import {
  availabilityRequests,
  certifications,
  instructorAvailabilities,
  instructorCertifications,
  instructors,
  notifications,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '../src/server/db/schema';
import type { Env } from '../src/server/types';
import { authHeader, seedToken as seedUserJwt, seedUserToken } from './fixtures/auth';

const db = createDb(env.DB);

async function seedToken(role: 'ADMIN' | 'MANAGER' | 'MEMBER'): Promise<string> {
  return seedUserJwt({ role, displayName: role });
}

function call(token: string | null, method: string, path: string, body?: unknown) {
  return app.request(
    path,
    {
      method,
      ...(token
        ? authHeader(token, { json: true })
        : { headers: { 'Content-Type': 'application/json' } }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env as unknown as Env,
  );
}

const PERIOD = { startDate: '2027-01-10', endDate: '2027-01-12', deadlineDate: '2027-01-05' };

function put(token: string, departmentCode: DepartmentCode, period = PERIOD) {
  return call(token, 'PUT', '/api/availability-requests', { departmentCode, ...period });
}

function remove(token: string, departmentCode: string) {
  return call(token, 'DELETE', `/api/availability-requests?departmentCode=${departmentCode}`);
}

async function getRequest(token: string, departmentCode: DepartmentCode) {
  const response = await call(
    token,
    'GET',
    `/api/availability-requests?departmentCode=${departmentCode}`,
  );
  expect(response.status).toBe(200);
  return availabilityRequestResponseSchema.parse(await response.json()).request;
}

beforeEach(async () => {
  await db.delete(notifications);
  await db.delete(availabilityRequests);
  await db.delete(instructorAvailabilities);
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db.delete(shiftTypes);
  await db.delete(users);
  await db.delete(instructorCertifications);
  await db.delete(certifications);
  await db.delete(instructors);
});

/** 依頼の終了判定が実行日に左右されないよう、Date だけを指定の日時に固定する。 */
function fixDate(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

describe('/api/availability-requests', () => {
  beforeEach(() => {
    fixDate('2027-01-01T10:00:00+09:00');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('未認証は401、MEMBER は参照・保存・取り下げのいずれも403', async () => {
    const member = await seedToken('MEMBER');
    const path = '/api/availability-requests?departmentCode=ski';
    expect((await call(null, 'GET', path)).status).toBe(401);
    expect((await call(member, 'GET', path)).status).toBe(403);
    expect((await put(member, 'ski')).status).toBe(403);
    expect((await remove(member, 'ski')).status).toBe(403);
    expect(await db.select().from(availabilityRequests)).toHaveLength(0);
  });

  it('MANAGER と ADMIN は任意の部門を設定・参照・取り下げできる', async () => {
    for (const role of ['MANAGER', 'ADMIN'] as const) {
      const token = await seedToken(role);
      for (const department of ['ski', 'snowboard'] as const) {
        expect(await getRequest(token, department)).toBeNull();
        expect((await put(token, department)).status).toBe(200);
        expect(await getRequest(token, department)).toMatchObject({
          departmentCode: department,
          ...PERIOD,
        });
        expect(await (await remove(token, department)).json()).toEqual({ deleted: true });
        expect(await getRequest(token, department)).toBeNull();
      }
    }
  });

  it('部門ごとに状態が分かれ、片方の更新・取り下げがもう片方に影響しない', async () => {
    const token = await seedToken('MANAGER');
    await put(token, 'ski');
    await put(token, 'snowboard', { ...PERIOD, endDate: '2027-01-20' });

    await put(token, 'ski', { ...PERIOD, startDate: '2027-01-11' });
    const snowboard = await getRequest(token, 'snowboard');
    expect(snowboard?.startDate).toBe('2027-01-10');
    expect(snowboard?.endDate).toBe('2027-01-20');

    await remove(token, 'ski');
    expect(await getRequest(token, 'ski')).toBeNull();
    expect(await getRequest(token, 'snowboard')).not.toBeNull();
    expect(await db.select().from(availabilityRequests)).toHaveLength(1);
  });

  it('上書きは同じ部門の1行を保ち、毎回新しい ID を採番する', async () => {
    const token = await seedToken('MANAGER');
    await put(token, 'ski');
    const first = await getRequest(token, 'ski');
    await put(token, 'ski', { ...PERIOD, deadlineDate: '2027-01-04' });
    const second = await getRequest(token, 'ski');
    await put(token, 'ski', { ...PERIOD, deadlineDate: '2027-01-04' });
    const third = await getRequest(token, 'ski');

    expect(second?.deadlineDate).toBe('2027-01-04');
    expect(new Set([first?.id, second?.id, third?.id]).size).toBe(3);
    expect(await db.select().from(availabilityRequests)).toHaveLength(1);
  });

  it('未設定の部門を取り下げても失敗せず deleted は false', async () => {
    const token = await seedToken('MANAGER');
    const response = await remove(token, 'ski');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: false });
  });

  it.each([
    ['締切日が開始日と同じ', { ...PERIOD, deadlineDate: '2027-01-10' }],
    ['締切日が開始日より後', { ...PERIOD, deadlineDate: '2027-01-11' }],
    ['終了日が開始日より前', { ...PERIOD, endDate: '2027-01-09' }],
    ['存在しない日付', { ...PERIOD, startDate: '2027-02-30' }],
  ])('不正な入力は400で保存しない: %s', async (_name, period) => {
    const token = await seedToken('MANAGER');
    expect((await put(token, 'ski', period)).status).toBe(400);
    expect(await db.select().from(availabilityRequests)).toHaveLength(0);
  });

  it('PUT のバリデーション失敗は先頭 issue のメッセージを返す', async () => {
    const token = await seedToken('MANAGER');
    const invalidInput = {};
    const expected = saveAvailabilityRequestSchema.safeParse(invalidInput);
    if (expected.success) throw new Error('不正な回答依頼が通過しました');

    const response = await call(token, 'PUT', '/api/availability-requests', invalidInput);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: expected.error.issues[0]?.message });
  });

  it('62日を超える長期間の依頼も受け付ける', async () => {
    const token = await seedToken('MANAGER');
    const period = { ...PERIOD, endDate: '2099-12-31' };
    expect((await put(token, 'ski', period)).status).toBe(200);
    expect((await getRequest(token, 'ski'))?.endDate).toBe('2099-12-31');
  });

  it('対象開始日と終了日が同じ日の依頼は受け付ける', async () => {
    const token = await seedToken('MANAGER');
    expect((await put(token, 'ski', { ...PERIOD, endDate: '2027-01-10' })).status).toBe(200);
  });

  it('対象終了日の 23:59:59 JST までは返し、翌日 0時からは null で行は残す', async () => {
    await put(await seedToken('MANAGER'), 'ski');

    fixDate('2027-01-12T23:59:59+09:00');
    expect(await getRequest(await seedToken('MANAGER'), 'ski')).toMatchObject(PERIOD);

    fixDate('2027-01-13T00:00:00+09:00');
    expect(await getRequest(await seedToken('MANAGER'), 'ski')).toBeNull();
    expect(await db.select().from(availabilityRequests)).toHaveLength(1);
  });

  it('部門コードが不正なら400', async () => {
    const token = await seedToken('MANAGER');
    expect(
      (await call(token, 'GET', '/api/availability-requests?departmentCode=unknown')).status,
    ).toBe(400);
    expect(
      (await call(token, 'PUT', '/api/availability-requests', { departmentCode: 'x', ...PERIOD }))
        .status,
    ).toBe(400);
    expect((await remove(token, 'x')).status).toBe(400);
  });
});

/** 部門の資格を持つインストラクターと、連携ユーザーを作る。userActive が null ならユーザーは作らない。 */
async function seedMember(options: {
  department?: DepartmentCode;
  status?: string;
  userActive?: boolean | null;
}): Promise<{ instructorId: string; userId: string | null }> {
  const department = options.department ?? 'ski';
  const [instructor] = await db
    .insert(instructors)
    .values({
      lastName: '山田',
      firstName: crypto.randomUUID(),
      status: options.status ?? 'ACTIVE',
    })
    .returning();
  if (!instructor) throw new Error('インストラクター作成失敗');
  const [existing] = await db
    .select()
    .from(certifications)
    .where(eq(certifications.departmentCode, department));
  const certification =
    existing ??
    (
      await db
        .insert(certifications)
        .values({
          departmentCode: department,
          name: `資格-${department}`,
          shortName: department,
          organization: 'TEST',
        })
        .returning()
    )[0];
  if (!certification) throw new Error('資格作成失敗');
  await db
    .insert(instructorCertifications)
    .values({ instructorId: instructor.id, certificationId: certification.id });
  if (options.userActive === null) return { instructorId: instructor.id, userId: null };
  const [user] = await db
    .insert(users)
    .values({
      lineUserId: `line-${crypto.randomUUID()}`,
      displayName: '山田',
      role: 'MEMBER',
      isActive: options.userActive ?? true,
      instructorId: instructor.id,
    })
    .returning();
  if (!user) throw new Error('ユーザー作成失敗');
  return { instructorId: instructor.id, userId: user.id };
}

async function declareAvailable(instructorId: string, dates: string[]) {
  // D1 の変数上限に収まるよう小分けに保存する
  for (let index = 0; index < dates.length; index += 10) {
    await db.insert(instructorAvailabilities).values(
      dates.slice(index, index + 10).map((date) => ({
        instructorId,
        date: new Date(`${date}T00:00:00.000Z`),
        type: 'AVAILABLE' as const,
      })),
    );
  }
}

/** 日本時間の指定日 10 時の実行日時。 */
function jst(date: string): Date {
  return new Date(`${date}T10:00:00+09:00`);
}

/** MANAGER で PERIOD（締切 2027-01-05）の依頼を設定する。 */
async function setRequest(department: DepartmentCode = 'ski') {
  const token = await seedToken('MANAGER');
  expect((await put(token, department)).status).toBe(200);
  return token;
}

/** 組み立てた INSERT を1つの batch で実行する。 */
async function runInserts(groups: ReturnType<typeof buildReminderInserts>) {
  const [first, ...rest] = groups.flat();
  if (first) await db.batch([first, ...rest]);
}

/** 催促の種類の通知だけを返す（作成通知を除いて催促の選定を数える）。 */
async function reminderRows() {
  return await db
    .select()
    .from(notifications)
    .where(eq(notifications.type, 'availability-request-reminder'));
}

describe('runAvailabilityReminders', () => {
  it('締切3日前・2日前（補完）・前日だけが催促の対象日になる', async () => {
    await setRequest();
    const member = await seedMember({});
    const stages: Record<string, string[]> = {};
    for (const day of ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05']) {
      const results = await runAvailabilityReminders(db, jst(day));
      stages[day] = results.map((result) => result.stage);
    }
    expect(stages).toEqual({
      '2027-01-01': [],
      '2027-01-02': ['d3'],
      '2027-01-03': ['d3'],
      '2027-01-04': ['d1'],
      '2027-01-05': [],
    });
    // 3日前分は補完日に再実行しても1件のまま、前日分は同じ部門の通知として3日前分を置き換える
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, member.userId ?? ''));
    expect(rows.map((row) => row.eventKey.split(':').at(-1))).toEqual(['d1']);
  });

  it('対象者に部門・対象期間・締切・シフト希望画面へのリンクを載せた通知を作る', async () => {
    await setRequest();
    const member = await seedMember({});
    await runAvailabilityReminders(db, jst('2027-01-02'));
    const [row] = await db.select().from(notifications);
    expect(row).toMatchObject({
      userId: member.userId,
      title: 'シフト希望の回答をお願いします',
      actionUrl: '/availabilities?month=2027-01',
      type: 'availability-request-reminder',
      replaceKey: 'availability-request:ski',
      // 締切（2027-01-05）の翌日 JST 0時
      expiresAt: new Date('2027-01-05T15:00:00Z'),
    });
    expect(row?.body).toContain('スキー');
    expect(row?.body).toContain('2027/01/10〜2027/01/12');
    expect(row?.body).toContain('2027/01/05');
    // 未入力日数は本文に載せない
    expect(row?.body).not.toContain('未入力');
  });

  it('同じ依頼・段階の再実行では二重に通知せず、既読や内容も変えない', async () => {
    await setRequest();
    await seedMember({});
    await runAvailabilityReminders(db, jst('2027-01-02'));
    const [first] = await db.select().from(notifications);
    await db.update(notifications).set({ readAt: new Date('2027-01-02T02:00:00Z') });
    await runAvailabilityReminders(db, jst('2027-01-02'));
    await runAvailabilityReminders(db, jst('2027-01-03'));
    const rows = await db.select().from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(first?.id);
    expect(rows[0]?.readAt).not.toBeNull();
  });

  it('再依頼は新しい ID なので、同じ段階でも改めて通知し、同じ部門の旧通知は置き換える', async () => {
    const token = await setRequest();
    const member = await seedMember({});
    await runAvailabilityReminders(db, jst('2027-01-02'));
    const [first] = await db.select().from(notifications);
    await put(token, 'ski');
    // 上書きで旧通知は消え、作成通知だけが残る
    expect(await db.select().from(notifications)).toHaveLength(1);
    await runAvailabilityReminders(db, jst('2027-01-02'));
    const rows = await db.select().from(notifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: member.userId, readAt: null });
    expect(rows[0]?.id).not.toBe(first?.id);
  });

  it('未入力がなければ通知しない。期間の一部だけ入力済みなら通知する', async () => {
    await setRequest();
    const allAnswered = await seedMember({});
    await declareAvailable(allAnswered.instructorId, ['2027-01-10', '2027-01-11', '2027-01-12']);
    const partly = await seedMember({});
    await declareAvailable(partly.instructorId, ['2027-01-10']);

    const [result] = await runAvailabilityReminders(db, jst('2027-01-02'));
    expect(result?.targetCount).toBe(1);
    const rows = await db.select().from(notifications);
    expect(rows.map((row) => row.userId)).toEqual([partly.userId]);
    // 最初の未入力日（1/11）の月へリンクする
    expect(rows[0]?.actionUrl).toBe('/availabilities?month=2027-01');
  });

  it('判定後に依頼が取り下げ・上書きされていたら、過去の依頼への通知を保存しない', async () => {
    const token = await setRequest();
    const member = await seedMember({});
    const stale = await getRequest(token, 'ski');
    const input = {
      type: 'availability-request-reminder' as const,
      userId: member.userId ?? '',
      title: '催促',
      body: '本文',
      actionUrl: '/availabilities?month=2027-01',
      eventKey: `availability-request:v1:${stale?.id}:d3`,
    };
    // 上書きで ID が変わった後、古い ID の通知を保存しようとする
    await put(token, 'ski');
    await runInserts(buildReminderInserts(db, stale?.id ?? '', [input]));
    expect(await reminderRows()).toHaveLength(0);
    // 取り下げ後も同様
    const current = await getRequest(token, 'ski');
    await remove(token, 'ski');
    await runInserts(buildReminderInserts(db, current?.id ?? '', [input]));
    expect(await reminderRows()).toHaveLength(0);
  });

  it('最初の未入力日が翌月なら、その月の画面へリンクする', async () => {
    const token = await seedToken('MANAGER');
    const period = { startDate: '2027-01-30', endDate: '2027-02-02', deadlineDate: '2027-01-05' };
    expect((await put(token, 'ski', period)).status).toBe(200);
    const member = await seedMember({});
    await declareAvailable(member.instructorId, ['2027-01-30', '2027-01-31']);
    await runAvailabilityReminders(db, jst('2027-01-02'));
    const [row] = await db.select().from(notifications);
    expect(row?.actionUrl).toBe('/availabilities?month=2027-02');
  });

  it('62日を超える依頼でも、未入力の有無を日付配列を作らずに判定できる', async () => {
    const token = await seedToken('MANAGER');
    // 約76年の期間。全日の配列を作る実装では現実的な時間・メモリで終わらない
    const period = { startDate: '2027-01-10', endDate: '2099-12-31', deadlineDate: '2027-01-05' };
    expect((await put(token, 'ski', period)).status).toBe(200);
    const member = await seedMember({});
    await declareAvailable(member.instructorId, ['2027-01-10', '2027-01-11', '2027-01-13']);
    const [result] = await runAvailabilityReminders(db, jst('2027-01-02'));
    expect(result?.targetCount).toBe(1);
    const [row] = await db.select().from(notifications);
    expect(row?.userId).toBe(member.userId);
    expect(row?.actionUrl).toBe('/availabilities?month=2027-01');
  });

  it('62日を超える依頼で、全日を入力済みのメンバーには通知しない', async () => {
    const token = await seedToken('MANAGER');
    const period = { startDate: '2027-01-10', endDate: '2027-03-31', deadlineDate: '2027-01-05' };
    expect((await put(token, 'ski', period)).status).toBe(200);
    const answered = await seedMember({});
    const partly = await seedMember({});
    const dates: string[] = [];
    for (let day = new Date('2027-01-10T00:00:00Z'); day <= new Date('2027-03-31T00:00:00Z');) {
      dates.push(day.toISOString().slice(0, 10));
      day = new Date(day.getTime() + 24 * 60 * 60 * 1000);
    }
    expect(dates.length).toBeGreaterThan(62);
    await declareAvailable(answered.instructorId, dates);
    await declareAvailable(partly.instructorId, dates.slice(0, 70));
    const [result] = await runAvailabilityReminders(db, jst('2027-01-02'));
    expect(result?.targetCount).toBe(1);
    const rows = await db.select().from(notifications);
    expect(rows.map((row) => row.userId)).toEqual([partly.userId]);
    // 70日目まで入力済みなので最初の未入力日は 3/21
    expect(rows[0]?.actionUrl).toBe('/availabilities?month=2027-03');
  });

  it('本人の公開済み割当日は部門を問わず未入力に数えず、下書きの割当は数える', async () => {
    await setRequest();
    const member = await seedMember({});
    const [shiftType] = await db.insert(shiftTypes).values({ name: '一般' }).returning();
    if (!shiftType) throw new Error('シフト種別作成失敗');
    const assign = async (
      date: string,
      department: DepartmentCode,
      status: 'DRAFT' | 'PUBLISHED',
    ) => {
      const [shift] = await db
        .insert(shifts)
        .values({
          date: new Date(`${date}T00:00:00.000Z`),
          departmentCode: department,
          shiftTypeId: shiftType.id,
          status,
        })
        .returning();
      if (!shift) throw new Error('シフト作成失敗');
      await db
        .insert(shiftAssignments)
        .values({ shiftId: shift.id, instructorId: member.instructorId });
    };
    // 他部門の公開済み、同部門の公開済み、同部門の下書き
    await assign('2027-01-10', 'snowboard', 'PUBLISHED');
    await assign('2027-01-11', 'ski', 'PUBLISHED');
    await assign('2027-01-12', 'ski', 'DRAFT');

    await runAvailabilityReminders(db, jst('2027-01-02'));
    const [row] = await db.select().from(notifications);
    expect(row?.userId).toBe(member.userId);
    expect(row?.body).not.toContain('未入力');
  });

  it('対象は在籍中・依頼部門の資格保有・有効ユーザー連携済みのメンバーに限る', async () => {
    await setRequest('ski');
    const target = await seedMember({});
    await seedMember({ status: 'INACTIVE' });
    await seedMember({ department: 'snowboard' });
    await seedMember({ userActive: null });
    await seedMember({ userActive: false });

    const [result] = await runAvailabilityReminders(db, jst('2027-01-02'));
    expect(result?.targetCount).toBe(1);
    expect((await db.select().from(notifications)).map((row) => row.userId)).toEqual([
      target.userId,
    ]);
  });

  it('取り下げ済みの部門には何もしない', async () => {
    const token = await setRequest();
    await remove(token, 'ski');
    await seedMember({});
    expect(await runAvailabilityReminders(db, jst('2027-01-02'))).toEqual([]);
    expect(await db.select().from(notifications)).toHaveLength(0);
  });

  it('部門ごとの依頼を独立に判定し、他部門のメンバーへ通知しない', async () => {
    const token = await setRequest('ski');
    await put(token, 'snowboard', { ...PERIOD, deadlineDate: '2027-01-01' });
    const skiMember = await seedMember({ department: 'ski' });
    await seedMember({ department: 'snowboard' });

    // 2027-01-02: スキーは締切3日前、スノーボードは締切翌日で対象外
    const results = await runAvailabilityReminders(db, jst('2027-01-02'));
    expect(results.map((result) => result.stage)).toEqual(['d3']);
    const rows = await db.select().from(notifications);
    expect(rows.map((row) => row.userId)).toEqual([skiMember.userId]);
  });

  it('日本時間の日付で段階を決める（UTC では前日でも JST の日付で判定する）', async () => {
    await setRequest();
    await seedMember({});
    // UTC 2027-01-01 16:00 = JST 2027-01-02 01:00（0時台のジョブ）
    const results = await runAvailabilityReminders(db, new Date('2027-01-01T16:00:00Z'));
    expect(results.map((result) => result.stage)).toEqual(['d3']);
  });
});

/** 追加の資格（同じ部門）を持たせ、複数資格のメンバーにする。 */
async function addCertification(instructorId: string, department: DepartmentCode) {
  const [certification] = await db
    .insert(certifications)
    .values({
      departmentCode: department,
      name: `追加資格-${crypto.randomUUID()}`,
      shortName: 'extra',
      organization: 'TEST',
    })
    .returning();
  if (!certification) throw new Error('資格作成失敗');
  await db
    .insert(instructorCertifications)
    .values({ instructorId, certificationId: certification.id });
}

/** 指定ユーザーの通知を、種類と段階がわかる形で返す。 */
async function notificationsOf(userId: string | null) {
  return await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId ?? ''));
}

/** 通知の eventKey の末尾（created / d3 / d1）。 */
function stageOf(row: { eventKey: string }): string | undefined {
  return row.eventKey.split(':').at(-1);
}

/** 本人の通知一覧 API（期限切れを除く）の結果。 */
async function listAs(userId: string) {
  const token = await signJwt(
    { userId, displayName: '山田', role: 'MEMBER', isActive: true },
    env.JWT_SECRET,
    env.JWT_EXPIRES_IN,
  );
  const response = await call(token, 'GET', '/api/notifications/me');
  expect(response.status).toBe(200);
  return notificationListResponseSchema.parse(await response.json());
}

describe('回答依頼の作成通知', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('AC-1: 回答済みを含む対象ユーザーへ未読の作成通知を1件ずつ送り、対象外には送らない', async () => {
    const token = await seedToken('MANAGER');
    const answered = await seedMember({});
    await declareAvailable(answered.instructorId, ['2027-01-10', '2027-01-11', '2027-01-12']);
    const unanswered = await seedMember({});
    const multiple = await seedMember({});
    await addCertification(multiple.instructorId, 'ski');
    await seedMember({ status: 'INACTIVE' });
    await seedMember({ userActive: false });
    await seedMember({ userActive: null });
    await seedMember({ department: 'snowboard' });
    // 部門の資格を持たないインストラクターのユーザー
    const [noCertification] = await db
      .insert(instructors)
      .values({ lastName: '資格', firstName: 'なし' })
      .returning();
    await db.insert(users).values({
      lineUserId: `line-${crypto.randomUUID()}`,
      displayName: '資格なし',
      role: 'MEMBER',
      instructorId: noCertification?.id ?? null,
    });

    expect((await put(token, 'ski')).status).toBe(200);
    const request = await getRequest(token, 'ski');

    const rows = await db.select().from(notifications);
    expect(rows.map((row) => row.userId).sort()).toEqual(
      [answered.userId, unanswered.userId, multiple.userId].sort(),
    );
    expect(rows[0]).toMatchObject({
      title: 'シフト希望の回答依頼が届きました',
      type: 'availability-request-created',
      actionUrl: '/availabilities?month=2027-01',
      eventKey: `availability-request:v1:${request?.id}:created`,
      replaceKey: 'availability-request:ski',
      expiresAt: new Date('2027-01-05T15:00:00Z'),
      readAt: null,
    });
    expect(rows[0]?.body).toBe(
      ['部門: スキー', '対象期間: 2027/01/10〜2027/01/12', '締切: 2027/01/05'].join('\n'),
    );
  });

  it('AC-1: 作成通知のリンクは対象期間の開始月を指す', async () => {
    const token = await seedToken('MANAGER');
    await seedMember({});
    const period = { startDate: '2027-02-01', endDate: '2027-02-03', deadlineDate: '2027-01-05' };
    expect((await put(token, 'ski', period)).status).toBe(200);
    const [row] = await db.select().from(notifications);
    expect(row?.actionUrl).toBe('/availabilities?month=2027-02');
  });

  it('AC-1: 宛先がゼロでも依頼は保存でき、旧通知は削除する', async () => {
    const token = await seedToken('MANAGER');
    expect((await put(token, 'ski')).status).toBe(200);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(await getRequest(token, 'ski')).not.toBeNull();

    const member = await seedMember({});
    await put(token, 'ski');
    expect(await notificationsOf(member.userId)).toHaveLength(1);
    await db
      .update(instructors)
      .set({ status: 'INACTIVE' })
      .where(eq(instructors.id, member.instructorId));
    expect((await put(token, 'ski')).status).toBe(200);
    expect(await db.select().from(notifications)).toHaveLength(0);
  });

  it('AC-1: 再保存のたびに新しい ID の作成通知1件へ置き換わり、未読に戻る', async () => {
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    await put(token, 'ski');
    await db.update(notifications).set({ readAt: new Date() });
    await put(token, 'ski');
    const rows = await notificationsOf(member.userId);
    const request = await getRequest(token, 'ski');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventKey: `availability-request:v1:${request?.id}:created`,
      readAt: null,
    });
  });

  it('AC-1: 通知の保存に失敗したら依頼の保存も取り消す', async () => {
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    await seedMember({ department: 'snowboard' });
    await put(token, 'ski');
    const before = await getRequest(token, 'ski');
    const [oldNotification] = await notificationsOf(member.userId);

    await env.DB.prepare(
      `CREATE TRIGGER test_fail_created BEFORE INSERT ON notifications
       WHEN NEW.type = 'availability-request-created'
       BEGIN SELECT RAISE(ABORT, 'test_created_failure'); END`,
    ).run();
    try {
      const response = await put(token, 'ski', { ...PERIOD, deadlineDate: '2027-01-04' });
      expect(response.status).toBe(500);
      // 新規の部門でも依頼を残さない
      expect((await put(token, 'snowboard')).status).toBe(500);
    } finally {
      await env.DB.prepare('DROP TRIGGER test_fail_created').run();
    }

    expect(await getRequest(token, 'ski')).toEqual(before);
    expect(await getRequest(token, 'snowboard')).toBeNull();
    expect(await notificationsOf(member.userId)).toEqual([oldNotification]);
  });

  it('AC-2: 作成 → d3 → d1 と進むたびに1件に置き換わり、次の段階は未読になる', async () => {
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    await put(token, 'ski');
    expect((await notificationsOf(member.userId)).map(stageOf)).toEqual(['created']);

    await runAvailabilityReminders(db, jst('2027-01-02'));
    const [d3] = await notificationsOf(member.userId);
    expect(stageOf(d3 ?? { eventKey: '' })).toBe('d3');
    await db.update(notifications).set({ readAt: new Date('2027-01-02T02:00:00Z') });

    // 同じ段階の再実行・補完日の実行では既読も内容も変えない
    await runAvailabilityReminders(db, jst('2027-01-02'));
    await runAvailabilityReminders(db, jst('2027-01-03'));
    expect(await notificationsOf(member.userId)).toEqual([
      { ...d3, readAt: new Date('2027-01-02T02:00:00Z') },
    ]);

    await runAvailabilityReminders(db, jst('2027-01-04'));
    const rows = await notificationsOf(member.userId);
    expect(rows.map(stageOf)).toEqual(['d1']);
    expect(rows[0]?.readAt).toBeNull();
    expect(rows[0]?.title).toBe('シフト希望の締切は明日です');
  });

  it('AC-2: 遅れて実行された d3 は、保存済みの d1 を置き換えず保存もしない', async () => {
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    await put(token, 'ski');
    await runAvailabilityReminders(db, jst('2027-01-04'));
    const [d1] = await notificationsOf(member.userId);

    await runAvailabilityReminders(db, jst('2027-01-03'));

    expect(await notificationsOf(member.userId)).toEqual([d1]);
    expect((await reminderRows()).map(stageOf)).toEqual(['d1']);
  });

  it('AC-2: 上書き・取り下げの後に旧 ID で走る催促は、新しい通知を消さず保存もしない', async () => {
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    await put(token, 'ski');
    const stale = await getRequest(token, 'ski');
    const staleInput = buildAvailabilityRequestNotification(
      {
        requestId: stale?.id ?? '',
        departmentCode: 'ski',
        startDate: PERIOD.startDate,
        endDate: PERIOD.endDate,
        deadlineDate: PERIOD.deadlineDate,
      },
      'd3',
      member.userId ?? '',
    );
    await put(token, 'ski');
    const [created] = await notificationsOf(member.userId);

    await runInserts(buildReminderInserts(db, stale?.id ?? '', [staleInput]));
    expect(await notificationsOf(member.userId)).toEqual([created]);

    await remove(token, 'ski');
    await runInserts(buildReminderInserts(db, stale?.id ?? '', [staleInput]));
    expect(await notificationsOf(member.userId)).toEqual([]);
  });

  it('AC-2: 回答済みで催促対象外になったユーザーは、作成通知を期限まで保持する', async () => {
    const token = await seedToken('MANAGER');
    const answered = await seedMember({});
    const unanswered = await seedMember({});
    await put(token, 'ski');
    await declareAvailable(answered.instructorId, ['2027-01-10', '2027-01-11', '2027-01-12']);

    await runAvailabilityReminders(db, jst('2027-01-02'));
    await runAvailabilityReminders(db, jst('2027-01-04'));

    expect((await notificationsOf(answered.userId)).map(stageOf)).toEqual(['created']);
    expect((await notificationsOf(unanswered.userId)).map(stageOf)).toEqual(['d1']);
  });

  it('AC-3: 上書きは対象から外れた旧宛先の通知も消し、別部門・別種類の通知は残す', async () => {
    const token = await seedToken('MANAGER');
    const stayed = await seedMember({});
    const left = await seedMember({});
    const snowboard = await seedMember({ department: 'snowboard' });
    await put(token, 'ski');
    await put(token, 'snowboard');
    await db.insert(notifications).values({
      userId: left.userId ?? '',
      title: '別種類',
      body: '本文',
      eventKey: 'shift-publication:other',
      type: 'shift-publication',
    });
    await db
      .update(instructors)
      .set({ status: 'INACTIVE' })
      .where(eq(instructors.id, left.instructorId));

    await put(token, 'ski');

    expect((await notificationsOf(stayed.userId)).map(stageOf)).toEqual(['created']);
    expect((await notificationsOf(left.userId)).map((row) => row.type)).toEqual([
      'shift-publication',
    ]);
    expect((await notificationsOf(snowboard.userId)).map(stageOf)).toEqual(['created']);
  });

  it('AC-3: 取り下げは旧宛先を含む部門の通知を全て消し、別部門・別種類は残して、再試行でも保つ', async () => {
    const token = await seedToken('MANAGER');
    const stayed = await seedMember({});
    const left = await seedMember({});
    const snowboard = await seedMember({ department: 'snowboard' });
    await put(token, 'ski');
    await put(token, 'snowboard');
    await runAvailabilityReminders(db, jst('2027-01-02'));
    await db.insert(notifications).values({
      userId: stayed.userId ?? '',
      title: '別種類',
      body: '本文',
      eventKey: 'shift-publication:other',
      type: 'shift-publication',
    });
    await db
      .delete(instructorCertifications)
      .where(eq(instructorCertifications.instructorId, left.instructorId));

    expect(await (await remove(token, 'ski')).json()).toEqual({ deleted: true });
    expect(await notificationsOf(left.userId)).toEqual([]);
    expect((await notificationsOf(stayed.userId)).map((row) => row.type)).toEqual([
      'shift-publication',
    ]);
    expect((await notificationsOf(snowboard.userId)).map((row) => row.type)).toEqual([
      'availability-request-reminder',
    ]);

    expect(await (await remove(token, 'ski')).json()).toEqual({ deleted: false });
    expect(await notificationsOf(left.userId)).toEqual([]);
    expect(await db.select().from(notifications)).toHaveLength(2);
  });

  it('AC-4: 作成・催促とも締切日の翌日 JST 0時ちょうどに一覧・未読数から外れる', async () => {
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    await put(token, 'ski');
    const userId = member.userId ?? '';

    vi.setSystemTime(new Date('2027-01-05T14:59:59Z'));
    expect(await listAs(userId)).toMatchObject({ unreadCount: 1 });
    vi.setSystemTime(new Date('2027-01-05T15:00:00Z'));
    expect(await listAs(userId)).toMatchObject({ items: [], unreadCount: 0 });

    // 催促も同じ期限
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    await runAvailabilityReminders(db, jst('2027-01-04'));
    expect((await notificationsOf(userId)).map(stageOf)).toEqual(['d1']);
    vi.setSystemTime(new Date('2027-01-05T14:59:59Z'));
    expect((await listAs(userId)).unreadCount).toBe(1);
    vi.setSystemTime(new Date('2027-01-05T15:00:00Z'));
    expect((await listAs(userId)).unreadCount).toBe(0);
  });

  it('AC-4: 締切当日の保存分は翌日 JST 0時まで表示される', async () => {
    vi.setSystemTime(new Date('2027-01-05T03:00:00Z'));
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    expect((await put(token, 'ski')).status).toBe(200);

    vi.setSystemTime(new Date('2027-01-05T14:59:59Z'));
    expect((await listAs(member.userId ?? '')).unreadCount).toBe(1);
  });

  it('AC-4: 締切を過ぎてから保存した依頼も受け付け、旧通知は削除し、作成通知は保存時点から期限切れになる', async () => {
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const token = await seedToken('MANAGER');
    const member = await seedMember({});
    await put(token, 'ski');

    vi.setSystemTime(new Date('2027-01-10T00:00:00Z'));
    // 時刻を進めると最初の JWT は期限切れになるため、署名し直す
    const response = await put(await seedToken('MANAGER'), 'ski');
    expect(response.status).toBe(200);

    const rows = await notificationsOf(member.userId);
    expect(rows.map(stageOf)).toEqual(['created']);
    expect(rows[0]?.expiresAt?.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await listAs(member.userId ?? '')).toMatchObject({ items: [], unreadCount: 0 });
  });

  it('100人を超える宛先でも1回の PUT で作成通知を保存し、催促も全員に置き換える', async () => {
    const token = await seedToken('MANAGER');
    const memberCount = 120;
    const members: string[] = [];
    for (let index = 0; index < memberCount; index += 1) {
      members.push((await seedMember({})).userId ?? '');
    }

    expect((await put(token, 'ski')).status).toBe(200);
    expect(await db.select().from(notifications)).toHaveLength(memberCount);

    await runAvailabilityReminders(db, jst('2027-01-02'));
    const rows = await db.select().from(notifications);
    expect(rows).toHaveLength(memberCount);
    expect(new Set(rows.map(stageOf))).toEqual(new Set(['d3']));
    expect(new Set(rows.map((row) => row.userId))).toEqual(new Set(members));
  });
});

describe('GET /api/availability-requests/me', () => {
  const SKI = { ...PERIOD };
  const SNOWBOARD = { startDate: '2027-02-01', endDate: '2027-02-03', deadlineDate: '2027-01-30' };

  /** 部門の資格（有効フラグ指定可）を作り、ID を返す。 */
  async function seedCertification(department: DepartmentCode, isActive = true, name = '資格') {
    const [certification] = await db
      .insert(certifications)
      .values({
        departmentCode: department,
        name: `${name}-${crypto.randomUUID()}`,
        shortName: department,
        organization: 'TEST',
        isActive,
      })
      .returning();
    if (!certification) throw new Error('資格作成失敗');
    return certification.id;
  }

  /** 指定資格を持つインストラクターと、その連携ユーザー（JWT 付き）を作る。 */
  async function seedInstructorUser(options: {
    certificationIds: string[];
    status?: string;
    role?: 'MEMBER' | 'MANAGER';
    isActive?: boolean;
  }) {
    const [instructor] = await db
      .insert(instructors)
      .values({
        lastName: '山田',
        firstName: crypto.randomUUID(),
        status: options.status ?? 'ACTIVE',
      })
      .returning();
    if (!instructor) throw new Error('インストラクター作成失敗');
    for (const certificationId of options.certificationIds) {
      await db
        .insert(instructorCertifications)
        .values({ instructorId: instructor.id, certificationId });
    }
    return seedUserToken({
      role: options.role ?? 'MEMBER',
      instructorId: instructor.id,
      isActive: options.isActive ?? true,
    });
  }

  async function getMine(token: string, query = '') {
    const response = await call(token, 'GET', `/api/availability-requests/me${query}`);
    expect(response.status).toBe(200);
    return myAvailabilityRequestsResponseSchema.parse(await response.json());
  }

  beforeEach(() => {
    fixDate('2027-01-01T10:00:00+09:00');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function seedRequests() {
    const manager = await seedToken('MANAGER');
    await put(manager, 'snowboard', SNOWBOARD);
    await put(manager, 'ski', SKI);
    return manager;
  }

  it('未認証は401', async () => {
    expect((await call(null, 'GET', '/api/availability-requests/me')).status).toBe(401);
  });

  it('未連携のユーザーには空配列を返す', async () => {
    await seedRequests();
    const { token } = await seedUserToken({ role: 'MEMBER' });
    expect(await getMine(token)).toEqual([]);
  });

  it('ACTIVE でないインストラクターには返さない', async () => {
    await seedRequests();
    const ski = await seedCertification('ski');
    const { token } = await seedInstructorUser({ certificationIds: [ski], status: 'INACTIVE' });
    expect(await getMine(token)).toEqual([]);
  });

  it('認証後に無効化されたユーザーには返さない', async () => {
    await seedRequests();
    const ski = await seedCertification('ski');
    const { token, userId } = await seedInstructorUser({ certificationIds: [ski] });
    expect(await getMine(token)).toHaveLength(1);
    await db.update(users).set({ isActive: false }).where(eq(users.id, userId));
    expect(await getMine(token)).toEqual([]);
  });

  it('認証後に連携解除されたユーザーには返さない', async () => {
    await seedRequests();
    const ski = await seedCertification('ski');
    const { token, userId } = await seedInstructorUser({ certificationIds: [ski] });
    await db.update(users).set({ instructorId: null }).where(eq(users.id, userId));
    expect(await getMine(token)).toEqual([]);
  });

  it('資格のある部門の依頼だけを返し、id は含めない', async () => {
    await seedRequests();
    const ski = await seedCertification('ski');
    const { token } = await seedInstructorUser({ certificationIds: [ski] });
    expect(await getMine(token)).toEqual([{ departmentCode: 'ski', ...SKI }]);
  });

  it('両部門の資格があれば部門コード順で返す', async () => {
    await seedRequests();
    const ski = await seedCertification('ski');
    const snowboard = await seedCertification('snowboard');
    const { token } = await seedInstructorUser({ certificationIds: [snowboard, ski] });
    expect(await getMine(token)).toEqual([
      { departmentCode: 'ski', ...SKI },
      { departmentCode: 'snowboard', ...SNOWBOARD },
    ]);
  });

  it('同一部門の資格を複数持っても1件にまとめる', async () => {
    await seedRequests();
    const first = await seedCertification('ski');
    const second = await seedCertification('ski');
    const { token } = await seedInstructorUser({ certificationIds: [first, second] });
    expect(await getMine(token)).toEqual([{ departmentCode: 'ski', ...SKI }]);
  });

  it('資格マスタが無効でも返す（現行の催促と同じ条件）', async () => {
    await seedRequests();
    const ski = await seedCertification('ski', false);
    const { token } = await seedInstructorUser({ certificationIds: [ski] });
    expect(await getMine(token)).toEqual([{ departmentCode: 'ski', ...SKI }]);
  });

  it('連携済みの MANAGER も自分の部門の依頼を受け取る', async () => {
    await seedRequests();
    const snowboard = await seedCertification('snowboard');
    const { token } = await seedInstructorUser({ certificationIds: [snowboard], role: 'MANAGER' });
    expect(await getMine(token)).toEqual([{ departmentCode: 'snowboard', ...SNOWBOARD }]);
  });

  it('対象外部門をクエリに付けても解釈せず、自分の対象だけを返す', async () => {
    await seedRequests();
    const ski = await seedCertification('ski');
    const { token } = await seedInstructorUser({ certificationIds: [ski] });
    expect(await getMine(token, '?departmentCode=snowboard')).toEqual([
      { departmentCode: 'ski', ...SKI },
    ]);
  });

  it('対象終了日の 23:59:59 JST までは返し、翌日 0時からは除いて行は残す', async () => {
    await seedRequests();
    const ski = await seedCertification('ski');
    const snowboard = await seedCertification('snowboard');
    const certificationIds = [ski, snowboard];

    // スキーは開始前・終了前の依頼も返る
    fixDate('2027-01-12T23:59:59+09:00');
    const before = await seedInstructorUser({ certificationIds });
    expect(await getMine(before.token)).toEqual([
      { departmentCode: 'ski', ...SKI },
      { departmentCode: 'snowboard', ...SNOWBOARD },
    ]);

    fixDate('2027-01-13T00:00:00+09:00');
    const after = await seedInstructorUser({ certificationIds });
    expect(await getMine(after.token)).toEqual([{ departmentCode: 'snowboard', ...SNOWBOARD }]);
    expect(await db.select().from(availabilityRequests)).toHaveLength(2);
  });

  it('依頼の更新・取り下げが反映される', async () => {
    const manager = await seedRequests();
    const ski = await seedCertification('ski');
    const { token } = await seedInstructorUser({ certificationIds: [ski] });

    await put(manager, 'ski', { ...SKI, endDate: '2027-01-20' });
    expect(await getMine(token)).toEqual([
      { departmentCode: 'ski', ...SKI, endDate: '2027-01-20' },
    ]);

    await remove(manager, 'ski');
    expect(await getMine(token)).toEqual([]);
  });
});
