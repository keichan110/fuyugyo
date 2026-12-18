import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  availabilityListResponseSchema,
  availabilityListSchema,
  availabilityStatusResponseSchema,
} from '../src/features/availabilities/schema';
import app from '../src/index';
import { createDb } from '../src/server/db/client';
import {
  certifications,
  instructorAvailabilities,
  instructorCertifications,
  instructors,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '../src/server/db/schema';
import type { Env } from '../src/server/types';
import { interruptBeforeBatch } from './d1-interrupt';
import { authHeader, seedToken } from './fixtures/auth';

function envWith(overrides: Partial<Env>): Env {
  return { ...(env as unknown as Env), ...overrides };
}

function authJsonRequest(token: string, body: unknown): RequestInit {
  return { ...authHeader(token, { json: true }), body: JSON.stringify(body) };
}

function dateOffset(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function seedInstructor(): Promise<string> {
  const [instructor] = await createDb(env.DB)
    .insert(instructors)
    .values({ lastName: '山田', firstName: '太郎', status: 'ACTIVE' })
    .returning();
  if (!instructor) throw new Error('インストラクター作成失敗');
  return instructor.id;
}

async function assignInstructor(instructorId: string, date: string): Promise<void> {
  const db = createDb(env.DB);
  const [shiftType] = await db.insert(shiftTypes).values({ name: crypto.randomUUID() }).returning();
  if (!shiftType) throw new Error('シフト種別作成失敗');
  const [shift] = await db
    .insert(shifts)
    .values({
      date: new Date(`${date}T00:00:00.000Z`),
      status: 'PUBLISHED',
      departmentCode: 'ski',
      shiftTypeId: shiftType.id,
    })
    .returning();
  if (!shift) throw new Error('シフト作成失敗');
  await db.insert(shiftAssignments).values({ shiftId: shift.id, instructorId });
}

beforeEach(async () => {
  const db = createDb(env.DB);
  await db.delete(instructorAvailabilities);
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db.delete(shiftTypes);
  await db.delete(users);
  await db.delete(instructorCertifications);
  await db.delete(certifications);
  await db.delete(instructors);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('PUT /api/availabilities/me', () => {
  it.each([31, 32, 101])('%i件の更新は31件まで受け付ける', async (count) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T03:00:00Z'));
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const changes = Array.from({ length: count }, (_, index) => ({
      date: new Date(Date.UTC(2027, 0, index + 1)).toISOString().slice(0, 10),
      type: 'AVAILABLE',
    }));
    const response = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, { changes }),
      },
      envWith({}),
    );
    expect(response.status).toBe(count <= 31 ? 200 : 400);
    const rows = await createDb(env.DB).select().from(instructorAvailabilities);
    expect(rows).toHaveLength(count <= 31 ? count : 0);
  });

  it.each([
    ['2026-11-13', 400],
    ['2026-11-14', 200],
    ['2027-02-28', 200],
    ['2027-03-01', 400],
    ['9999-12-31', 400],
  ])('%s の更新は %i を返す', async (date, status) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-12T15:00:00Z'));
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const response = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          changes: [
            { date: '2026-11-15', type: 'AVAILABLE' },
            { date, type: 'AVOID' },
          ],
        }),
      },
      envWith({}),
    );
    expect(response.status).toBe(status);
    const rows = await createDb(env.DB).select().from(instructorAvailabilities);
    expect(rows).toHaveLength(status === 200 ? 2 : 0);
  });

  it('本人の申告を差分で原子的に作成・更新する', async () => {
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const firstDate = dateOffset(3);
    const secondDate = dateOffset(4);

    const create = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          changes: [
            { date: firstDate, type: 'UNAVAILABLE', note: '私用' },
            { date: secondDate, type: 'AVOID' },
          ],
        }),
      },
      envWith({}),
    );
    expect(create.status).toBe(200);

    const update = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          changes: [
            { date: firstDate, type: 'AVOID', note: '午後なら可' },
            { date: secondDate, type: 'AVAILABLE' },
          ],
        }),
      },
      envWith({}),
    );
    expect(update.status).toBe(200);

    const list = await app.request(
      `/api/availabilities/me?from=${firstDate}&to=${secondDate}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(list.status).toBe(200);
    const body = availabilityListResponseSchema.parse(await list.json());
    expect(body.availabilities).toEqual([
      { instructorId, date: firstDate, type: 'AVOID', note: '午後なら可' },
      { instructorId, date: secondDate, type: 'AVAILABLE', note: null },
    ]);
  });

  it('3状態の間で切り替えてもメモを保持できる', async () => {
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const date = dateOffset(3);
    const put = (type: string, note?: string | null) =>
      app.request(
        '/api/availabilities/me',
        { method: 'PUT', ...authJsonRequest(token, { changes: [{ date, type, note }] }) },
        envWith({}),
      );
    const read = async () => {
      const res = await app.request(
        `/api/availabilities/me?from=${date}&to=${date}`,
        authHeader(token, { json: true }),
        envWith({}),
      );
      return availabilityListResponseSchema.parse(await res.json()).availabilities;
    };

    for (const type of ['AVAILABLE', 'AVOID', 'UNAVAILABLE', 'AVAILABLE'] as const) {
      expect((await put(type, '連絡事項')).status).toBe(200);
      expect(await read()).toEqual([{ instructorId, date, type, note: '連絡事項' }]);
    }
  });

  it('type: null による解除は拒否し、既存の申告とメモを変えない', async () => {
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const date = dateOffset(3);
    await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, { changes: [{ date, type: 'AVAILABLE', note: 'メモ' }] }),
      },
      envWith({}),
    );

    const res = await app.request(
      '/api/availabilities/me',
      { method: 'PUT', ...authJsonRequest(token, { changes: [{ date, type: null }] }) },
      envWith({}),
    );
    expect(res.status).toBe(400);

    const list = await app.request(
      `/api/availabilities/me?from=${date}&to=${date}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(availabilityListResponseSchema.parse(await list.json()).availabilities).toEqual([
      { instructorId, date, type: 'AVAILABLE', note: 'メモ' },
    ]);
  });

  it('当日以前と本人の割当済み日は拒否し、書き込みを残さない', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-12T15:00:00Z'));
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const lockedDate = dateOffset(5);
    await assignInstructor(instructorId, lockedDate);

    const past = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, { changes: [{ date: '2026-11-13', type: 'AVOID' }] }),
      },
      envWith({}),
    );
    expect(past.status).toBe(400);

    const locked = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, { changes: [{ date: lockedDate, type: 'UNAVAILABLE' }] }),
      },
      envWith({}),
    );
    expect(locked.status).toBe(409);

    const rows = await createDb(env.DB).select().from(instructorAvailabilities);
    expect(rows).toHaveLength(0);
  });

  it('実在しない日付を含む一括申告は400で、正常な日も含めて既存の申告を変えない', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T03:00:00Z'));
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    await createDb(env.DB)
      .insert(instructorAvailabilities)
      .values({
        instructorId,
        date: new Date('2026-11-14T00:00:00Z'),
        type: 'AVOID',
        note: '既存のメモ',
      });
    const before = await createDb(env.DB).select().from(instructorAvailabilities);

    const response = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          changes: [
            { date: '2026-11-14', type: 'UNAVAILABLE' },
            { date: '2026-11-15', type: 'AVAILABLE' },
            { date: '2026-11-31', type: 'AVAILABLE' },
          ],
        }),
      },
      envWith({}),
    );

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('実在しない日付');
    expect(await createDb(env.DB).select().from(instructorAvailabilities)).toEqual(before);
  });

  it('事前確認の後に本人の割当が公開されると、DBトリガーが申告全体を拒否して409を返す', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T03:00:00Z'));
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const db = createDb(env.DB);
    await db.insert(instructorAvailabilities).values([
      { instructorId, date: new Date('2026-11-14T00:00:00Z'), type: 'AVOID', note: '先頭の日' },
      { instructorId, date: new Date('2026-11-16T00:00:00Z'), type: 'AVAILABLE' },
    ]);
    // 全関連行のスナップショット（申告・シフト・割当の全列）
    const snapshot = async () => ({
      availabilities: await db
        .select()
        .from(instructorAvailabilities)
        .orderBy(instructorAvailabilities.date),
      shifts: await db.select().from(shifts).orderBy(shifts.date, shifts.id),
      assignments: await db.select().from(shiftAssignments),
    });
    // 競合注入の直後（申告 batch の実行前）に取る比較基準
    let before: Awaited<ReturnType<typeof snapshot>> | undefined;
    const interruption = interruptBeforeBatch(env.DB, async () => {
      // 事前確認（公開済み割当なし）を通過した後に、別の操作が対象日の割当を公開した状況
      await assignInstructor(instructorId, '2026-11-16');
      before = await snapshot();
    });

    const response = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          changes: [
            { date: '2026-11-14', type: 'UNAVAILABLE' },
            { date: '2026-11-15', type: 'AVAILABLE' },
            { date: '2026-11-16', type: 'UNAVAILABLE' },
          ],
        }),
      },
      envWith({ DB: interruption.db }),
    );

    expect(interruption.interruptCount()).toBe(1);
    expect(response.status).toBe(409);
    expect(JSON.stringify(await response.json())).toContain('公開済みシフトに割り当てられた日');
    expect(before).toBeDefined();
    expect(await snapshot()).toEqual(before);
    // 競合書き込み（公開された割当）はロールバックされず残る
    expect(await db.select().from(shiftAssignments)).toHaveLength(1);
  });

  it('未知のDBエラーは409に変換されず500になる（対照）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T03:00:00Z'));
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const interruption = interruptBeforeBatch(env.DB, async () => {
      await env.DB.exec(
        "CREATE TRIGGER test_unknown_availability_error BEFORE INSERT ON instructor_availabilities BEGIN SELECT RAISE(ABORT, 'test_unknown_db_error'); END",
      );
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await app.request(
        '/api/availabilities/me',
        {
          method: 'PUT',
          ...authJsonRequest(token, { changes: [{ date: '2026-11-14', type: 'AVOID' }] }),
        },
        envWith({ DB: interruption.db }),
      );
      expect(interruption.interruptCount()).toBe(1);
      expect(response.status).toBe(500);
      expect(await createDb(env.DB).select().from(instructorAvailabilities)).toHaveLength(0);
    } finally {
      consoleError.mockRestore();
      await env.DB.exec('DROP TRIGGER IF EXISTS test_unknown_availability_error');
    }
  });

  it('UTC 15時を境にそれまで明日だった日を当日として拒否する', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-17T14:59:59.999Z'));
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });

    const beforeMidnight = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          changes: [{ date: '2026-07-18', type: 'AVOID' }],
        }),
      },
      envWith({}),
    );
    expect(beforeMidnight.status).toBe(200);

    vi.setSystemTime(new Date('2026-07-17T15:00:00.000Z'));
    const atMidnight = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          changes: [{ date: '2026-07-18', type: 'UNAVAILABLE' }],
        }),
      },
      envWith({}),
    );
    expect(atMidnight.status).toBe(400);
  });

  it('ボディの instructorId を無視し、JWT に紐づく本人だけを更新する', async () => {
    const instructorId = await seedInstructor();
    const otherInstructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const date = dateOffset(3);

    const res = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          instructorId: otherInstructorId,
          changes: [{ date, type: 'UNAVAILABLE' }],
        }),
      },
      envWith({}),
    );
    expect(res.status).toBe(200);

    const rows = await createDb(env.DB).select().from(instructorAvailabilities);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.instructorId).toBe(instructorId);
  });
});

describe('GET /api/availabilities', () => {
  it('本人取得には lockedDates を含め、管理者は全員分を閲覧できる', async () => {
    const instructorId = await seedInstructor();
    const otherInstructorId = await seedInstructor();
    const memberToken = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const managerToken = await seedToken({ role: 'MANAGER' });
    const date = dateOffset(3);
    const lockedDate = dateOffset(4);
    await createDb(env.DB)
      .insert(instructorAvailabilities)
      .values({
        instructorId,
        date: new Date(`${date}T00:00:00.000Z`),
        type: 'UNAVAILABLE',
        note: null,
      });
    await createDb(env.DB)
      .insert(instructorAvailabilities)
      .values({
        instructorId: otherInstructorId,
        date: new Date(`${date}T00:00:00.000Z`),
        type: 'AVOID',
        note: '別の人',
      });
    await assignInstructor(instructorId, lockedDate);

    const me = await app.request(
      `/api/availabilities/me?from=${date}&to=${lockedDate}`,
      authHeader(memberToken, { json: true }),
      envWith({}),
    );
    expect(me.status).toBe(200);
    const mine = availabilityListResponseSchema.parse(await me.json());
    expect(mine.availabilities).toEqual([{ instructorId, date, type: 'UNAVAILABLE', note: null }]);
    expect(mine.lockedDates).toEqual([lockedDate]);

    const all = await app.request(
      `/api/availabilities?from=${date}&to=${lockedDate}`,
      authHeader(managerToken, { json: true }),
      envWith({}),
    );
    expect(all.status).toBe(200);
    expect(availabilityListSchema.parse(await all.json())).toHaveLength(2);

    const filtered = await app.request(
      `/api/availabilities?from=${date}&to=${lockedDate}&instructorId=${otherInstructorId}`,
      authHeader(managerToken, { json: true }),
      envWith({}),
    );
    expect(filtered.status).toBe(200);
    expect(availabilityListSchema.parse(await filtered.json())).toEqual([
      { instructorId: otherInstructorId, date, type: 'AVOID', note: '別の人' },
    ]);
  });

  it('MEMBER の全員閲覧とインストラクター未連携の本人操作を拒否する', async () => {
    const instructorId = await seedInstructor();
    const memberToken = await seedToken({ role: 'MEMBER', instructorId: instructorId });
    const unlinkedToken = await seedToken({ role: 'MEMBER' });
    const date = dateOffset(3);

    const all = await app.request(
      `/api/availabilities?from=${date}&to=${date}`,
      authHeader(memberToken, { json: true }),
      envWith({}),
    );
    expect(all.status).toBe(403);

    const unlinkedMessage = 'インストラクターに連携されたユーザーのみ利用できます';

    const me = await app.request(
      `/api/availabilities/me?from=${date}&to=${date}`,
      authHeader(unlinkedToken, { json: true }),
      envWith({}),
    );
    expect(me.status).toBe(403);
    expect(await me.json()).toEqual({ message: unlinkedMessage });

    const update = await app.request(
      '/api/availabilities/me',
      {
        method: 'PUT',
        ...authJsonRequest(unlinkedToken, { changes: [{ date, type: 'AVAILABLE' }] }),
      },
      envWith({}),
    );
    expect(update.status).toBe(403);
    expect(await update.json()).toEqual({ message: unlinkedMessage });
  });
});

describe('GET /api/availabilities/status', () => {
  beforeEach(() => {
    // 日本時間では 2026-12-03（UTC ではまだ 12-02）
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T15:00:00Z'));
  });

  async function seedCertification(departmentCode: 'ski' | 'snowboard'): Promise<string> {
    const [certification] = await createDb(env.DB)
      .insert(certifications)
      .values({
        departmentCode,
        name: crypto.randomUUID(),
        shortName: '資格',
        organization: 'SAJ',
      })
      .returning();
    if (!certification) throw new Error('資格作成失敗');
    return certification.id;
  }

  async function seedMember(
    values: Partial<typeof instructors.$inferInsert>,
    certificationIds: string[],
  ): Promise<string> {
    const db = createDb(env.DB);
    const [instructor] = await db
      .insert(instructors)
      .values({ lastName: '山田', firstName: '太郎', status: 'ACTIVE', ...values })
      .returning();
    if (!instructor) throw new Error('インストラクター作成失敗');
    for (const certificationId of certificationIds) {
      await db
        .insert(instructorCertifications)
        .values({ instructorId: instructor.id, certificationId });
    }
    return instructor.id;
  }

  async function seedShift(
    instructorId: string,
    date: string,
    departmentCode: 'ski' | 'snowboard',
    status: 'DRAFT' | 'PUBLISHED',
  ): Promise<void> {
    const db = createDb(env.DB);
    const [shiftType] = await db
      .insert(shiftTypes)
      .values({ name: crypto.randomUUID() })
      .returning();
    if (!shiftType) throw new Error('シフト種別作成失敗');
    const [shift] = await db
      .insert(shifts)
      .values({
        date: new Date(`${date}T00:00:00.000Z`),
        status,
        departmentCode,
        shiftTypeId: shiftType.id,
      })
      .returning();
    if (!shift) throw new Error('シフト作成失敗');
    await db.insert(shiftAssignments).values({ shiftId: shift.id, instructorId });
  }

  async function declare(instructorId: string, date: string): Promise<void> {
    await createDb(env.DB)
      .insert(instructorAvailabilities)
      .values({ instructorId, date: new Date(`${date}T00:00:00.000Z`), type: 'AVAILABLE' });
  }

  async function requestStatus(token: string, query: string): Promise<Response> {
    return app.request(
      `/api/availabilities/status?${query}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
  }

  async function fetchStatus(token: string, from: string, to: string) {
    const response = await requestStatus(token, `departmentCode=ski&from=${from}&to=${to}`);
    expect(response.status).toBe(200);
    return availabilityStatusResponseSchema.parse(await response.json());
  }

  it.each([
    ['ADMIN', 200],
    ['MANAGER', 200],
    ['MEMBER', 403],
  ] as const)('%s には %i を返す', async (role, status) => {
    const token = await seedToken({ role });
    const response = await requestStatus(token, 'departmentCode=ski&from=2026-12-01&to=2026-12-31');
    expect(response.status).toBe(status);
  });

  it('未認証には 401 を返す', async () => {
    const response = await app.request(
      '/api/availabilities/status?departmentCode=ski&from=2026-12-01&to=2026-12-31',
      {},
      envWith({}),
    );
    expect(response.status).toBe(401);
  });

  it.each([
    ['同日だけの指定', 'departmentCode=ski&from=2026-12-10&to=2026-12-10', 200],
    ['両端を含む62日', 'departmentCode=ski&from=2026-12-01&to=2027-01-31', 200],
    ['西暦9999年の末尾', 'departmentCode=ski&from=9999-10-31&to=9999-12-31', 200],
    ['両端を含む63日', 'departmentCode=ski&from=2026-12-01&to=2027-02-01', 400],
    ['逆順', 'departmentCode=ski&from=2026-12-11&to=2026-12-10', 400],
    ['実在しない開始日', 'departmentCode=ski&from=2027-02-29&to=2027-03-01', 400],
    ['実在しない終了日', 'departmentCode=ski&from=2027-02-01&to=2027-02-30', 400],
    ['日付の形式違い', 'departmentCode=ski&from=2026-12-1&to=2026-12-10', 400],
    ['終了日なし', 'departmentCode=ski&from=2026-12-01', 400],
    ['部門なし', 'from=2026-12-01&to=2026-12-10', 400],
    ['未知の部門', 'departmentCode=skate&from=2026-12-01&to=2026-12-10', 400],
  ])('%s は %i を返す', async (_label, query, status) => {
    const token = await seedToken({ role: 'MANAGER' });
    expect((await requestStatus(token, query)).status).toBe(status);
  });

  it('対象は部門の資格を持つ ACTIVE のインストラクターで、複数資格でも1人1行にする', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    const ski = await seedCertification('ski');
    const skiSecond = await seedCertification('ski');
    const snowboard = await seedCertification('snowboard');
    const multiple = await seedMember({}, [ski, skiSecond, snowboard]);
    await seedMember({ status: 'INACTIVE' }, [ski]);
    await seedMember({}, [snowboard]);
    await seedMember({}, []);

    const body = await fetchStatus(token, '2026-12-10', '2026-12-11');

    expect(body.instructors).toEqual([
      {
        instructorId: multiple,
        name: '山田 太郎',
        unansweredCount: 2,
        unansweredDates: ['2026-12-10', '2026-12-11'],
        lineLinked: false,
      },
    ]);
  });

  it('申告日と全部門の公開済み配置日を、重複なく除いて数える', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    const ski = await seedCertification('ski');
    const instructorId = await seedMember({}, [ski]);
    // 申告のみ
    await declare(instructorId, '2026-12-10');
    // 別部門の公開済み配置
    await seedShift(instructorId, '2026-12-11', 'snowboard', 'PUBLISHED');
    // 同日の複数配置と申告の重なり（公開済みの配置がある日は後から申告できないため、先に申告する）
    await declare(instructorId, '2026-12-12');
    await seedShift(instructorId, '2026-12-12', 'ski', 'PUBLISHED');
    await seedShift(instructorId, '2026-12-12', 'snowboard', 'PUBLISHED');
    // 下書きの配置は除かない
    await seedShift(instructorId, '2026-12-13', 'ski', 'DRAFT');

    const body = await fetchStatus(token, '2026-12-10', '2026-12-14');

    expect(body.instructors).toMatchObject([
      { unansweredCount: 2, unansweredDates: ['2026-12-13', '2026-12-14'] },
    ]);
  });

  it('今日と明日が未入力なら明日だけを数え、明日を申告済みなら0日で返す', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    const ski = await seedCertification('ski');
    const instructorId = await seedMember({}, [ski]);
    const answeredId = await seedMember({}, [ski]);
    await declare(answeredId, '2026-12-04');

    const body = await fetchStatus(token, '2026-12-01', '2026-12-04');

    expect(body).toMatchObject({
      countFrom: '2026-12-04',
      to: '2026-12-04',
      instructors: [
        { instructorId, unansweredCount: 1, unansweredDates: ['2026-12-04'] },
        { instructorId: answeredId, unansweredCount: 0, unansweredDates: [] },
      ],
    });
  });

  it('当日だけの期間は集計対象日なしを返す', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    await seedMember({}, [await seedCertification('ski')]);

    const body = await fetchStatus(token, '2026-12-03', '2026-12-03');

    expect(body).toEqual({ countFrom: null, to: '2026-12-03', instructors: [] });
  });

  it('入力上限より先の既存回答も回答済みとして数える', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    const instructorId = await seedMember({}, [await seedCertification('ski')]);
    await declare(instructorId, '2027-04-01');

    const body = await fetchStatus(token, '2027-04-01', '2027-04-01');

    expect(body).toMatchObject({
      countFrom: '2027-04-01',
      instructors: [{ instructorId, unansweredCount: 0, unansweredDates: [] }],
    });
  });

  it('有効ユーザーが紐づく場合だけ LINE 連携済みにする', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    const ski = await seedCertification('ski');
    const linked = await seedMember({}, [ski]);
    const unlinked = await seedMember({}, [ski]);
    const inactive = await seedMember({}, [ski]);
    await seedToken({ role: 'MEMBER', instructorId: linked });
    await createDb(env.DB).insert(users).values({
      lineUserId: 'line-inactive',
      displayName: '無効ユーザー',
      isActive: false,
      instructorId: inactive,
    });

    const body = await fetchStatus(token, '2026-12-10', '2026-12-10');

    expect(
      Object.fromEntries(body.instructors.map((row) => [row.instructorId, row.lineLinked])),
    ).toEqual({ [linked]: true, [unlinked]: false, [inactive]: false });
  });

  it('未入力の多い順、氏名の読み順、ID 順に並べる', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    const ski = await seedCertification('ski');
    // 漢字の並びと読みの並びが一致しないデータにする
    await seedMember(
      { id: 'c', lastName: '阿部', lastNameKana: 'ワタナベ', firstNameKana: 'タロウ' },
      [ski],
    );
    await seedMember({ id: 'b', lastName: '渡辺', lastNameKana: 'アベ', firstNameKana: 'タロウ' }, [
      ski,
    ]);
    await seedMember({ id: 'a', lastName: '渡辺', lastNameKana: 'アベ', firstNameKana: 'タロウ' }, [
      ski,
    ]);
    await seedMember(
      { id: 'd', lastName: '相川', lastNameKana: 'アイカワ', firstNameKana: 'タロウ' },
      [ski],
    );
    await declare('d', '2026-12-10');

    const body = await fetchStatus(token, '2026-12-10', '2026-12-11');

    expect(body.instructors.map((row) => row.instructorId)).toEqual(['a', 'b', 'c', 'd']);
  });
});
