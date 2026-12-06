import { env } from 'cloudflare:test';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyAutoAssignProposals } from '../src/features/shifts/components/auto-assign-stage';
import {
  shiftEditDataSchema,
  shiftFormDataSchema,
  shiftListSchema,
  upsertMonthlyAssignmentsResultSchema,
} from '../src/features/shifts/schema';
import app from '../src/index';
import { createDb } from '../src/server/db/client';
import {
  certificationRequirements,
  certifications,
  departmentShiftTypes,
  instructorCertifications,
  instructors,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '../src/server/db/schema';
import type { Env } from '../src/server/types';
import { authHeader, seedToken } from './fixtures/auth';

/**
 * Shift + ShiftAssignment の統合テスト（実 D1）。
 * Hono の HTTP 境界 × 実 D1 を継ぎ目とし、ユニーク制約・原子性（db.batch）・
 * 割り当て・集約取得（creation-context / assignment-editor）・認可を検証する。
 */

function envWith(overrides: Partial<Env>): Env {
  return { ...(env as unknown as Env), ...overrides };
}

function authJsonRequest(token: string, body: unknown): RequestInit {
  return { ...authHeader(token, { json: true }), body: JSON.stringify(body) };
}

async function seedDepartment(name = 'スキー', _isActive = true, code?: string): Promise<string> {
  void _isActive;
  if (code === 'ski' || code === 'snowboard') return code;
  return name.includes('スノ') || name.includes('廃止') ? 'snowboard' : 'ski';
}

async function seedShiftType(name = '終日', isActive = true): Promise<string> {
  const db = createDb(env.DB);
  const [st] = await db.insert(shiftTypes).values({ name, isActive }).returning();
  if (!st) {
    throw new Error('seedShiftType: insert failed');
  }
  await db.insert(departmentShiftTypes).values([
    { departmentCode: 'ski', shiftTypeId: st.id, sortOrder: 1 },
    { departmentCode: 'snowboard', shiftTypeId: st.id, sortOrder: 1 },
  ]);
  return st.id;
}

async function seedCertification(
  departmentCode: string,
  name = 'スキー指導員',
  shortName = '指導員',
): Promise<string> {
  const db = createDb(env.DB);
  const [cert] = await db
    .insert(certifications)
    .values({
      departmentCode,
      name,
      shortName,
      organization: '全日本スキー連盟',
      isActive: true,
    })
    .returning();
  if (!cert) {
    throw new Error('seedCertification: insert failed');
  }
  return cert.id;
}

async function seedInstructor(
  lastName = '山田',
  firstName = '太郎',
  status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE',
): Promise<string> {
  const db = createDb(env.DB);
  const [inst] = await db.insert(instructors).values({ lastName, firstName, status }).returning();
  if (!inst) {
    throw new Error('seedInstructor: insert failed');
  }
  return inst.id;
}

/** Instructor に Certification を割り当てる（assignment-editor の候補に載せるため） */
async function linkCertification(instructorId: string, certificationId: string): Promise<void> {
  const db = createDb(env.DB);
  await db.insert(instructorCertifications).values({ instructorId, certificationId });
}

/** 部門別シフト種別の資格要件を設定する。 */
async function requireFrameCertification(
  departmentCode: string,
  shiftTypeId: string,
  certificationId: string,
  tierRank = 1,
): Promise<void> {
  const db = createDb(env.DB);
  const [frame] = await db
    .select({ id: departmentShiftTypes.id })
    .from(departmentShiftTypes)
    .where(
      and(
        eq(departmentShiftTypes.departmentCode, departmentCode),
        eq(departmentShiftTypes.shiftTypeId, shiftTypeId),
      ),
    )
    .limit(1);
  if (!frame) {
    throw new Error('requireFrameCertification: frame not found');
  }
  await db.insert(certificationRequirements).values({
    departmentShiftTypeId: frame.id,
    certificationId,
    tierRank,
  });
}

/** 全 shift_assignments の件数を数える（原子性検証用） */
async function countAssignments(): Promise<number> {
  const db = createDb(env.DB);
  const rows = await db.select().from(shiftAssignments);
  return rows.length;
}

/**
 * D1 に保存された全 Shift を、割り当て Instructor ID 付きで日付順に返す。
 * 閲覧 API に出ない下書き・0名の枠も含めて保存結果を検証するために使う。
 */
async function listStoredShifts() {
  const db = createDb(env.DB);
  const shiftRows = await db.select().from(shifts).orderBy(asc(shifts.date));
  const assignmentRows = await db.select().from(shiftAssignments);
  return shiftRows.map((shift) => ({
    ...shift,
    assignedInstructorIds: assignmentRows
      .filter((assignment) => assignment.shiftId === shift.id)
      .map((assignment) => assignment.instructorId),
  }));
}

/** 保存済みの全 Shift を公開済みにする（閲覧 API の検証用） */
async function publishAllShifts(): Promise<void> {
  const db = createDb(env.DB);
  await db.update(shifts).set({ status: 'PUBLISHED' });
}

/**
 * assignments API で単一セル分の Shift を用意し、生成された Shift ID を返す。
 * 単一セル専用の upsert エンドポイントは廃止済みのため、月次一括 API を1セルで呼び出す。
 */
async function upsertShift(
  token: string,
  date: string,
  departmentCode: string,
  shiftTypeId: string,
  instructorIds: string[] = [],
): Promise<string> {
  const month = date.slice(0, 7);
  const res = await app.request(
    '/api/shifts/assignments',
    {
      method: 'PUT',
      ...authJsonRequest(token, {
        month,
        departmentCode,
        cells: [{ date, shiftTypeId, instructorIds }],
      }),
    },
    envWith({}),
  );
  if (res.status !== 200) {
    throw new Error(`upsertShift: assignments failed with status ${res.status}`);
  }

  const db = createDb(env.DB);
  const [created] = await db
    .select({ id: shifts.id })
    .from(shifts)
    .where(
      and(
        eq(shifts.date, new Date(`${date}T00:00:00.000Z`)),
        eq(shifts.departmentCode, departmentCode),
        eq(shifts.shiftTypeId, shiftTypeId),
      ),
    )
    .limit(1);
  if (!created) {
    throw new Error('upsertShift: shift was not created');
  }
  return created.id;
}

beforeEach(async () => {
  const db = createDb(env.DB);
  // 外部キー依存順に削除する
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db.delete(certificationRequirements);
  await db.delete(departmentShiftTypes);
  await db.delete(instructorCertifications);
  await db.delete(certifications);
  await db.delete(shiftTypes);
  await db.delete(instructors);
  await db.delete(users);
});

// ─── PUT /api/shifts/assignments ─────────────────────────────────────

describe('PUT /api/shifts/assignments', () => {
  it('自動割当の要確認備考を保存し再取得できる', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    const staged = applyAutoAssignProposals({
      stagedCells: new Map(),
      proposals: [
        {
          date: '2026-02-01',
          shiftTypeId,
          instructorIds: [instructorId],
          shortage: { count: 0, reasons: [] },
          reviewReasons: ['認定指導員のみの構成', '要調整の勤務: 山田'],
        },
      ],
    });
    const cell = staged.get(`2026-02-01:${shiftTypeId}`);
    const saved = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode,
          cells: [{ date: '2026-02-01', shiftTypeId, ...cell }],
        }),
      },
      envWith({}),
    );
    expect(saved.status).toBe(200);
    const rows = await listStoredShifts();
    expect(rows[0]?.description).toBe('要確認: 認定指導員のみの構成\n要確認: 要調整の勤務: 山田');
  });

  it('複数セルをまとめて作成し、それぞれ割り当てと備考が保存される', async () => {
    const deptId = await seedDepartment();
    const stMorning = await seedShiftType('午前');

    const inst1 = await seedInstructor('山田', '太郎');
    const inst2 = await seedInstructor('鈴木', '花子');
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [
            {
              date: '2026-02-01',
              shiftTypeId: stMorning,
              description: '初日',
              instructorIds: [inst1],
            },
            {
              date: '2026-02-15',
              shiftTypeId: stMorning,
              instructorIds: [inst1, inst2],
            },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = upsertMonthlyAssignmentsResultSchema.parse(await res.json());
    expect(body.upsertedCount).toBe(2);
    expect(body.deletedCount).toBe(0);

    const shiftsBody = await listStoredShifts();
    expect(shiftsBody).toHaveLength(2);
    const first = shiftsBody.find((s) => s.date.toISOString().startsWith('2026-02-01'));
    expect(first?.description).toBe('初日');
    expect(first?.assignedInstructorIds).toEqual([inst1]);
    const second = shiftsBody.find((s) => s.date.toISOString().startsWith('2026-02-15'));
    expect(second?.assignedInstructorIds.sort()).toEqual([inst1, inst2].sort());
  });

  it('既存 Shift のセルは割り当てと備考が入れ替わり、含まれないセルは変更されない', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst1 = await seedInstructor('山田', '太郎');
    const inst2 = await seedInstructor('鈴木', '花子');
    const inst3 = await seedInstructor('佐藤', '三郎');
    const token = await seedToken({ role: 'MANAGER' });

    // 事前に2セル分の既存 Shift を用意する
    await upsertShift(token, '2026-02-01', deptId, stId, [inst1]);
    await upsertShift(token, '2026-02-10', deptId, stId, [inst2]);

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [
            {
              date: '2026-02-01',
              shiftTypeId: stId,
              description: '入替',
              instructorIds: [inst2, inst3],
            },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = upsertMonthlyAssignmentsResultSchema.parse(await res.json());
    expect(body.upsertedCount).toBe(1);
    expect(body.deletedCount).toBe(0);

    const shiftsBody = await listStoredShifts();
    const targeted = shiftsBody.find((s) => s.date.toISOString().startsWith('2026-02-01'));
    expect(targeted?.description).toBe('入替');
    expect(targeted?.assignedInstructorIds.sort()).toEqual([inst2, inst3].sort());
    const untouched = shiftsBody.find((s) => s.date.toISOString().startsWith('2026-02-10'));
    expect(untouched?.assignedInstructorIds).toEqual([inst2]);
  });

  it('instructorIds が空のセルは既存 Shift を削除する', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    await upsertShift(token, '2026-02-05', deptId, stId, [inst]);

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [
            {
              date: '2026-02-05',
              shiftTypeId: stId,
              instructorIds: [],
            },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = upsertMonthlyAssignmentsResultSchema.parse(await res.json());
    expect(body.upsertedCount).toBe(0);
    expect(body.deletedCount).toBe(1);
    expect(await countAssignments()).toBe(0);

    const shiftsBody = await listStoredShifts();
    expect(shiftsBody).toHaveLength(0);
  });

  it('cells が空でも 200 で 0 件返す', async () => {
    const deptId = await seedDepartment();
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = upsertMonthlyAssignmentsResultSchema.parse(await res.json());
    expect(body).toEqual({ upsertedCount: 0, deletedCount: 0 });
  });

  it('部門で利用不可の種別を含むと 400 で何も作成しない', async () => {
    const db = createDb(env.DB);
    const available = await seedShiftType('午前');
    const unavailable = await seedShiftType('午後');
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    await db.delete(departmentShiftTypes);
    await db.insert(departmentShiftTypes).values({
      departmentCode: 'ski',
      shiftTypeId: available,
      sortOrder: 1,
    });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: 'ski',
          cells: [
            { date: '2026-02-01', shiftTypeId: available, instructorIds: [inst] },
            { date: '2026-02-02', shiftTypeId: unavailable, instructorIds: [inst] },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(400);
    expect(await listStoredShifts()).toHaveLength(0);
  });

  it('実在しない日付 (2026-02-31) は 400 で正規化による月外作成を防ぐ', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [
            {
              // 2026-02-31 は不在。dateStringSchema の形式は通るが暦上存在しない
              date: '2026-02-31',
              shiftTypeId: stId,
              instructorIds: [inst],
            },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(400);
    const shiftsBody = await listStoredShifts();
    expect(shiftsBody).toHaveLength(0);
  });

  it('対象月レンジ外の日付を含むと 400 で何も作らない', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [
            {
              // 2026-03-01 は対象月 2026-02 の範囲外
              date: '2026-03-01',
              shiftTypeId: stId,
              instructorIds: [inst],
            },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(400);
    const shiftsBody = await listStoredShifts();
    expect(shiftsBody).toHaveLength(0);
  });

  it('存在しない Instructor を含むと 400 で何も作らない', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [
            {
              date: '2026-02-01',
              shiftTypeId: stId,
              instructorIds: [inst, 'missing-instructor-id'],
            },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(400);
    const shiftsBody = await listStoredShifts();
    expect(shiftsBody).toHaveLength(0);
  });

  it('別部門の既存 Shift には影響しない', async () => {
    const deptA = await seedDepartment('スキー');
    const deptB = await seedDepartment('スノボ');
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });

    // 別部門で同日に Shift を用意しておく
    await upsertShift(token, '2026-02-01', deptB, stId, [inst]);

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptA,
          cells: [
            {
              date: '2026-02-01',
              shiftTypeId: stId,
              instructorIds: [],
            },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = upsertMonthlyAssignmentsResultSchema.parse(await res.json());
    // 対象部門には存在しないため deletedCount は 0
    expect(body.deletedCount).toBe(0);

    const shiftsBody = await listStoredShifts();
    // 別部門のシフトは残っている
    expect(shiftsBody).toHaveLength(1);
    expect(shiftsBody[0]?.departmentCode).toBe(deptB);
  });

  it('重複した枠を含む入力は全体を拒否する', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });

    // 同一キーを重複指定しても、先頭の枠を含めて何も保存しない。
    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [
            { date: '2026-02-05', shiftTypeId: stId, instructorIds: [inst] },
            { date: '2026-02-10', shiftTypeId: stId, instructorIds: [inst] },
            { date: '2026-02-10', shiftTypeId: stId, instructorIds: [inst] },
          ],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(400);

    // 部分コミットが残っていないことを確認する
    const shiftsBody = await listStoredShifts();
    expect(shiftsBody).toHaveLength(0);
    expect(await countAssignments()).toBe(0);
  });

  it('資格要件のある枠では無資格者の新規割り当てを 400 で拒否する', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const requiredCertificationId = await seedCertification(departmentCode);
    const unqualifiedInstructorId = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    await requireFrameCertification(departmentCode, shiftTypeId, requiredCertificationId);

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode,
          cells: [{ date: '2026-02-01', shiftTypeId, instructorIds: [unqualifiedInstructorId] }],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(400);
    expect(await countAssignments()).toBe(0);
  });

  it('資格要件の設定前からある無資格の既存割り当ては再保存できる', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const requiredCertificationId = await seedCertification(departmentCode);
    const unqualifiedInstructorId = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    await upsertShift(token, '2026-02-01', departmentCode, shiftTypeId, [unqualifiedInstructorId]);
    await requireFrameCertification(departmentCode, shiftTypeId, requiredCertificationId);

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode,
          cells: [{ date: '2026-02-01', shiftTypeId, instructorIds: [unqualifiedInstructorId] }],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
  });

  it('資格要件がない枠は従来どおり無資格者を割り当てられる', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode,
          cells: [{ date: '2026-02-01', shiftTypeId, instructorIds: [instructorId] }],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
  });

  it('MEMBER は 403 で拒否される', async () => {
    const deptId = await seedDepartment();
    const token = await seedToken({ role: 'MEMBER' });

    const res = await app.request(
      '/api/shifts/assignments',
      {
        method: 'PUT',
        ...authJsonRequest(token, {
          month: '2026-02',
          departmentCode: deptId,
          cells: [],
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(403);
  });
});

// ─── GET /api/shifts ──────────────────────────────────────────────────────────

describe('GET /api/shifts', () => {
  it('一覧を割り当て済み Instructor ID 付きで返す', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    await upsertShift(token, '2026-01-15', deptId, stId, [inst]);
    await publishAllShifts();

    const res = await app.request('/api/shifts', authHeader(token, { json: true }), envWith({}));
    expect(res.status).toBe(200);
    const body = shiftListSchema.parse(await res.json());
    expect(body).toHaveLength(1);
    expect(body[0]?.assignedInstructorIds).toEqual([inst]);
  });

  it('dateFrom / dateTo で期間を絞り込める', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const token = await seedToken({ role: 'MANAGER' });
    const inst = await seedInstructor();
    await upsertShift(token, '2026-01-10', deptId, stId, [inst]);
    await upsertShift(token, '2026-01-20', deptId, stId, [inst]);
    await upsertShift(token, '2026-02-01', deptId, stId, [inst]);
    await publishAllShifts();

    const res = await app.request(
      '/api/shifts?dateFrom=2026-01-15&dateTo=2026-01-31',
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(200);
    const body = shiftListSchema.parse(await res.json());
    expect(body).toHaveLength(1);
  });

  it('limit で返却件数を絞り込める（date 昇順の先頭のみ・割り当ても対応するシフトの分だけ返る）', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const token = await seedToken({ role: 'MANAGER' });
    const inst1 = await seedInstructor('山田', '太郎');
    const inst2 = await seedInstructor('鈴木', '花子');
    const inst3 = await seedInstructor('佐藤', '三郎');
    await upsertShift(token, '2026-01-10', deptId, stId, [inst1]);
    await upsertShift(token, '2026-01-20', deptId, stId, [inst2]);
    await upsertShift(token, '2026-01-30', deptId, stId, [inst3]);
    await publishAllShifts();

    const res = await app.request(
      '/api/shifts?limit=2',
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(200);
    const body = shiftListSchema.parse(await res.json());
    // date 昇順で先頭2件（01-10, 01-20）のみ返り、01-30 は含まれない
    expect(body).toHaveLength(2);
    expect(body[0]?.assignedInstructorIds).toEqual([inst1]);
    expect(body[1]?.assignedInstructorIds).toEqual([inst2]);
  });

  it('limit 未指定でも既定100件を超えない（D1 バインド上限のチャンク境界を跨ぐ割り当て取得も正しい）', async () => {
    // 1部門 × 4シフト種別 × 31日 = 124件のシフトを種別ごとの月次 upsert で作成し、
    // 既定 limit（100件）で切り捨てられること、割り当ても100件分だけ正しく紐づくことを確認する。
    // 100件という chunkArray（90件刻み）の境界を跨ぐ件数にすることで、
    // 割り当て取得のチャンク分割 (90 + 10) が正しく動作することも合わせて検証する。
    const deptId = await seedDepartment();
    const shiftTypeIds = await Promise.all([
      seedShiftType('午前'),
      seedShiftType('午後'),
      seedShiftType('終日'),
      seedShiftType('夜間'),
    ]);
    const inst = await seedInstructor('山田', '太郎');
    const token = await seedToken({ role: 'MANAGER' });

    for (const shiftTypeId of shiftTypeIds) {
      const cells = Array.from({ length: 31 }, (_, index) => ({
        date: `2026-01-${String(index + 1).padStart(2, '0')}`,
        shiftTypeId,
        instructorIds: [inst],
      }));
      const upsertRes = await app.request(
        '/api/shifts/assignments',
        {
          method: 'PUT',
          ...authJsonRequest(token, { month: '2026-01', departmentCode: deptId, cells }),
        },
        envWith({}),
      );
      expect(upsertRes.status).toBe(200);
    }
    await publishAllShifts();

    const res = await app.request('/api/shifts', authHeader(token, { json: true }), envWith({}));
    expect(res.status).toBe(200);
    const body = shiftListSchema.parse(await res.json());
    expect(body).toHaveLength(100);
    expect(
      body.every(
        (s) => s.assignedInstructorIds.length === 1 && s.assignedInstructorIds[0] === inst,
      ),
    ).toBe(true);
  });

  it('部門名・部門コード・シフト種別名を JOIN で同梱する', async () => {
    const deptId = await seedDepartment('スキー', true, 'ski');
    const stId = await seedShiftType('終日');
    const token = await seedToken({ role: 'MANAGER' });
    const inst = await seedInstructor();
    await upsertShift(token, '2026-01-15', deptId, stId, [inst]);
    await publishAllShifts();

    const res = await app.request('/api/shifts', authHeader(token, { json: true }), envWith({}));
    expect(res.status).toBe(200);
    const body = shiftListSchema.parse(await res.json());
    expect(body[0]?.departmentName).toBe('スキー');
    expect(body[0]?.departmentCode).toBe('ski');
    expect(body[0]?.shiftTypeName).toBe('終日');
  });

  it('instructorId で絞り込むと、その Instructor が割り当てられたシフトのみ返す', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst1 = await seedInstructor('山田', '太郎');
    const inst2 = await seedInstructor('鈴木', '花子');
    const token = await seedToken({ role: 'MANAGER' });
    const shift1Id = await upsertShift(token, '2026-01-10', deptId, stId, [inst1]);
    await upsertShift(token, '2026-01-20', deptId, stId, [inst2]);
    await publishAllShifts();

    const res = await app.request(
      `/api/shifts?instructorId=${inst1}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(200);
    const body = shiftListSchema.parse(await res.json());
    expect(body).toHaveLength(1);
    expect(body[0]?.id).toBe(shift1Id);
  });

  it('割り当てのない instructorId を指定すると空配列を返す', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const inst = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    const assignedInst = await seedInstructor('佐藤', '次郎');
    await upsertShift(token, '2026-01-10', deptId, stId, [assignedInst]);
    await publishAllShifts();

    const res = await app.request(
      `/api/shifts?instructorId=${inst}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(200);
    const body = shiftListSchema.parse(await res.json());
    expect(body).toHaveLength(0);
  });

  it('未認証は 401 を返す', async () => {
    const res = await app.request('/api/shifts', {}, envWith({}));
    expect(res.status).toBe(401);
  });
});

// ─── GET /api/shifts/creation-context ────────────────────────────────────────────────

describe('GET /api/shifts/creation-context', () => {
  it('選択部門で利用可能かつアクティブな種別だけを表示順で返す', async () => {
    const db = createDb(env.DB);
    const first = await seedShiftType('終日', true);
    const second = await seedShiftType('午前', true);
    const third = await seedShiftType('午後', true);
    const inactive = await seedShiftType('旧種別', false);
    await db.delete(departmentShiftTypes);
    await db.insert(departmentShiftTypes).values([
      { departmentCode: 'ski', shiftTypeId: second, sortOrder: 1 },
      { departmentCode: 'ski', shiftTypeId: third, sortOrder: 2 },
      { departmentCode: 'ski', shiftTypeId: inactive, sortOrder: 3 },
      { departmentCode: 'snowboard', shiftTypeId: first, sortOrder: 1 },
    ]);
    await seedInstructor('山田', '太郎', 'ACTIVE');
    await seedInstructor('鈴木', '花子', 'INACTIVE');
    const token = await seedToken({ role: 'MEMBER' });

    const res = await app.request(
      '/api/shifts/creation-context?departmentCode=ski',
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(200);
    const body = shiftFormDataSchema.parse(await res.json());
    expect(body.shiftTypes.map((shiftType) => shiftType.name)).toEqual(['午前', '午後']);
    expect(body.stats.activeInstructorsCount).toBe(1);
    expect(body.stats.totalShiftTypes).toBe(2);
  });

  it('部門が未指定・空文字・不正なら共通の部門文言で 400 を返す', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    for (const query of ['', '?departmentCode=', '?departmentCode=invalid']) {
      const res = await app.request(
        `/api/shifts/creation-context${query}`,
        authHeader(token, { json: true }),
        envWith({}),
      );
      expect(res.status, query).toBe(400);
      expect(await res.json()).toEqual({ message: 'Invalid department code' });
    }
  });

  it('未認証は 401 を返す', async () => {
    const res = await app.request(
      '/api/shifts/creation-context?departmentCode=ski',
      {},
      envWith({}),
    );
    expect(res.status).toBe(401);
  });
});

// ─── GET /api/shifts/assignment-editor ────────────────────────────────────────────────

describe('GET /api/shifts/assignment-editor', () => {
  it('既存シフトがなければ create モードで候補を返す', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const certId = await seedCertification(deptId);
    const inst = await seedInstructor('山田', '太郎');
    await linkCertification(inst, certId);
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptId}&shiftTypeId=${stId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(200);
    const body = shiftEditDataSchema.parse(await res.json());
    expect(body.mode).toBe('create');
    expect(body.shift).toBeNull();
    expect(body.availableInstructors).toHaveLength(1);
    expect(body.availableInstructors[0]?.id).toBe(inst);
    expect(body.availableInstructors[0]?.isAssigned).toBe(false);
    expect(body.availableInstructors[0]?.certifications).toEqual([]);
  });

  it('既存シフトがあれば edit モードで割り当て状態を返す', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const certId = await seedCertification(deptId);
    const inst = await seedInstructor('山田', '太郎');
    await linkCertification(inst, certId);
    const token = await seedToken({ role: 'MANAGER' });

    await upsertShift(token, '2026-01-15', deptId, stId, [inst]);

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptId}&shiftTypeId=${stId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(200);
    const body = shiftEditDataSchema.parse(await res.json());
    expect(body.mode).toBe('edit');
    expect(body.shift?.assignedInstructorIds).toEqual([inst]);
    expect(body.availableInstructors[0]?.isAssigned).toBe(true);
  });

  it('資格要件がある枠では該当資格の保有者だけを候補に返す', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const requiredCertificationId = await seedCertification(departmentCode, '必要資格');
    const otherCertificationId = await seedCertification(departmentCode, '別資格');
    const qualifiedInstructorId = await seedInstructor('山田', '太郎');
    const otherInstructorId = await seedInstructor('鈴木', '花子');
    const token = await seedToken({ role: 'MANAGER' });
    await linkCertification(qualifiedInstructorId, requiredCertificationId);
    await linkCertification(qualifiedInstructorId, otherCertificationId);
    await linkCertification(otherInstructorId, otherCertificationId);
    await requireFrameCertification(departmentCode, shiftTypeId, requiredCertificationId);

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${departmentCode}&shiftTypeId=${shiftTypeId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );

    const body = shiftEditDataSchema.parse(await res.json());
    expect(body.availableInstructors.map((instructor) => instructor.id)).toEqual([
      qualifiedInstructorId,
    ]);
    expect(body.availableInstructors[0]?.certifications).toEqual([
      { shortName: '指導員', tierRank: 1 },
    ]);
  });

  it('該当資格だけをランク順に返す', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const topCertificationId = await seedCertification(departmentCode, '指導員', '指導員');
    const lowerCertificationId = await seedCertification(departmentCode, '準指導員', '準指導員');
    const unrelatedCertificationId = await seedCertification(departmentCode, '検定員', '検定員');
    const instructorId = await seedInstructor('山田', '太郎');
    const token = await seedToken({ role: 'MANAGER' });
    await linkCertification(instructorId, lowerCertificationId);
    await linkCertification(instructorId, unrelatedCertificationId);
    await linkCertification(instructorId, topCertificationId);
    await requireFrameCertification(departmentCode, shiftTypeId, lowerCertificationId, 2);
    await requireFrameCertification(departmentCode, shiftTypeId, topCertificationId, 1);

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${departmentCode}&shiftTypeId=${shiftTypeId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );

    const body = shiftEditDataSchema.parse(await res.json());
    expect(body.availableInstructors[0]?.certifications).toEqual([
      { shortName: '指導員', tierRank: 1 },
      { shortName: '準指導員', tierRank: 2 },
    ]);
  });

  it('資格要件外の既存割り当てを警告付きで返す', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const requiredCertificationId = await seedCertification(departmentCode);
    const unqualifiedInstructorId = await seedInstructor();
    const token = await seedToken({ role: 'MANAGER' });
    await upsertShift(token, '2026-01-15', departmentCode, shiftTypeId, [unqualifiedInstructorId]);
    await requireFrameCertification(departmentCode, shiftTypeId, requiredCertificationId);

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${departmentCode}&shiftTypeId=${shiftTypeId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );

    const body = shiftEditDataSchema.parse(await res.json());
    expect(body.availableInstructors).toHaveLength(1);
    expect(body.availableInstructors[0]).toMatchObject({
      id: unqualifiedInstructorId,
      isAssigned: true,
      hasQualificationWarning: true,
    });
  });

  it('別部門の資格しか持たないインストラクターは候補に含まれない', async () => {
    const deptSki = await seedDepartment('スキー');
    const deptSb = await seedDepartment('スノーボード');
    const stId = await seedShiftType();
    const certSb = await seedCertification(deptSb, 'SB インストラクター');
    const inst = await seedInstructor('鈴木', '花子');
    await linkCertification(inst, certSb);
    const token = await seedToken({ role: 'MANAGER' });

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptSki}&shiftTypeId=${stId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    const body = shiftEditDataSchema.parse(await res.json());
    expect(body.availableInstructors).toHaveLength(0);
  });

  it('同日の別シフトに割り当て済みなら競合として返す', async () => {
    const deptId = await seedDepartment();
    const stMorning = await seedShiftType('午前');
    const stAfternoon = await seedShiftType('午後');
    const certId = await seedCertification(deptId);
    const inst = await seedInstructor('山田', '太郎');
    await linkCertification(inst, certId);
    const token = await seedToken({ role: 'MANAGER' });

    // 午前シフトに割り当てておく
    await upsertShift(token, '2026-01-15', deptId, stMorning, [inst]);

    // 午後シフトの編集データでは午前が競合として現れる
    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptId}&shiftTypeId=${stAfternoon}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    const body = shiftEditDataSchema.parse(await res.json());
    expect(body.availableInstructors[0]?.hasConflict).toBe(true);
    expect(body.conflicts).toHaveLength(1);
    expect(body.conflicts[0]?.instructorId).toBe(inst);
    expect(body.conflicts[0]?.conflictingShift.shiftTypeName).toBe('午前');
  });

  it('候補ペイロードに月外・保存済みの勤務日数を返す', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const certId = await seedCertification(deptId);
    const inst = await seedInstructor('山田', '太郎');
    await linkCertification(inst, certId);
    const token = await seedToken({ role: 'MANAGER' });

    // 対象月（2026-01）内の3件は当月ライブ計算（フロント側）の担当のため API 集計からは除外され、
    // 月外の 2025-12-20 のみがシーズン累計の土台として返る。
    await upsertShift(token, '2025-12-20', deptId, stId, [inst]);
    await upsertShift(token, '2026-01-10', deptId, stId, [inst]);
    await upsertShift(token, '2026-01-11', deptId, stId, [inst]);
    await upsertShift(token, '2026-01-14', deptId, stId, [inst]);

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptId}&shiftTypeId=${stId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    const body = shiftEditDataSchema.parse(await res.json());

    expect(body.availableInstructors[0]?.seasonWorkDaysOutsideMonth).toBe(1);
  });

  it('資格要件の有無で非 ACTIVE の既割当者の候補への包含が異なる', async () => {
    const departmentCode = await seedDepartment();
    const shiftTypeId = await seedShiftType();
    const certificationId = await seedCertification(departmentCode);
    const inactiveId = await seedInstructor('休止', '次郎', 'INACTIVE');
    await linkCertification(inactiveId, certificationId);
    const token = await seedToken({ role: 'MANAGER' });
    await upsertShift(token, '2026-01-15', departmentCode, shiftTypeId, [inactiveId]);
    const url = `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${departmentCode}&shiftTypeId=${shiftTypeId}`;

    // 資格要件がない枠は ACTIVE だけが候補になり、非 ACTIVE の既割当者は含まれない
    const withoutRequirement = shiftEditDataSchema.parse(
      await (await app.request(url, authHeader(token, { json: true }), envWith({}))).json(),
    );
    expect(withoutRequirement.availableInstructors).toEqual([]);
    expect(withoutRequirement.shift?.assignedInstructorIds).toEqual([inactiveId]);

    // 資格要件がある枠は既割当者を候補外でも残す
    await requireFrameCertification(departmentCode, shiftTypeId, certificationId);
    const withRequirement = shiftEditDataSchema.parse(
      await (await app.request(url, authHeader(token, { json: true }), envWith({}))).json(),
    );
    expect(withRequirement.availableInstructors).toHaveLength(1);
    expect(withRequirement.availableInstructors[0]).toMatchObject({
      id: inactiveId,
      status: 'INACTIVE',
      isAssigned: true,
      hasQualificationWarning: true,
    });
  });

  it('月外の同日に複数枠の割当があっても勤務日数は1日と数える', async () => {
    const deptId = await seedDepartment();
    const stMorning = await seedShiftType('午前');
    const stAfternoon = await seedShiftType('午後');
    const certId = await seedCertification(deptId);
    const inst = await seedInstructor('山田', '太郎');
    await linkCertification(inst, certId);
    const token = await seedToken({ role: 'MANAGER' });
    await upsertShift(token, '2025-12-20', deptId, stMorning, [inst]);
    await upsertShift(token, '2025-12-20', deptId, stAfternoon, [inst]);
    await upsertShift(token, '2025-12-21', deptId, stMorning, [inst]);

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptId}&shiftTypeId=${stMorning}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    const body = shiftEditDataSchema.parse(await res.json());

    expect(body.availableInstructors[0]?.seasonWorkDaysOutsideMonth).toBe(2);
  });

  it('同日に複数の競合先があっても1人につき1件だけ競合を返す', async () => {
    const deptId = await seedDepartment();
    const stTarget = await seedShiftType('対象');
    const stFirst = await seedShiftType('午前');
    const stSecond = await seedShiftType('午後');
    const certId = await seedCertification(deptId);
    const inst = await seedInstructor('山田', '太郎');
    await linkCertification(inst, certId);
    const token = await seedToken({ role: 'MANAGER' });
    await upsertShift(token, '2026-01-15', deptId, stFirst, [inst]);
    await upsertShift(token, '2026-01-15', deptId, stSecond, [inst]);

    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptId}&shiftTypeId=${stTarget}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    const body = shiftEditDataSchema.parse(await res.json());

    expect(body.availableInstructors[0]?.hasConflict).toBe(true);
    expect(body.conflicts).toHaveLength(1);
    expect(body.conflicts[0]?.instructorId).toBe(inst);
    // 競合先の選択は DB の取得順に依存するため、どちらかであることだけを確認する
    expect(['午前', '午後']).toContain(body.conflicts[0]?.conflictingShift.shiftTypeName);
  });

  it('部門が未指定なら必須項目の文言、不正なら共通の部門文言で 400 を返す', async () => {
    const stId = await seedShiftType();
    const token = await seedToken({ role: 'MANAGER' });
    const request = async (query: string) => {
      const res = await app.request(
        `/api/shifts/assignment-editor?${query}`,
        authHeader(token, { json: true }),
        envWith({}),
      );
      return { status: res.status, body: await res.json() };
    };

    expect(await request(`date=2026-01-15&departmentCode=&shiftTypeId=${stId}`)).toEqual({
      status: 400,
      body: { message: 'date, departmentCode, shiftTypeId は必須です' },
    });
    expect(await request(`date=2026-01-15&departmentCode=invalid&shiftTypeId=${stId}`)).toEqual({
      status: 400,
      body: { message: 'Invalid department code' },
    });
    expect(await request(`date=2026/01/15&departmentCode=ski&shiftTypeId=${stId}`)).toEqual({
      status: 400,
      body: { message: '日付は YYYY-MM-DD 形式で指定してください' },
    });
  });

  it('パラメータ不足は 400 を返す', async () => {
    const token = await seedToken({ role: 'MANAGER' });
    const res = await app.request(
      '/api/shifts/assignment-editor?date=2026-01-15',
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(400);
  });

  it('MEMBER は 403 で拒否される', async () => {
    const deptId = await seedDepartment();
    const stId = await seedShiftType();
    const token = await seedToken({ role: 'MEMBER' });
    const res = await app.request(
      `/api/shifts/assignment-editor?date=2026-01-15&departmentCode=${deptId}&shiftTypeId=${stId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(403);
  });
});

// ─── GET /api/shifts/me/season-stats ─────────────────────────────────

describe('GET /api/shifts/me/season-stats', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('Instructor 未連携のユーザーには 403 を返す', async () => {
    const token = await seedToken({ role: 'MEMBER' });

    const res = await app.request(
      '/api/shifts/me/season-stats',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      message: 'インストラクターに連携されたユーザーのみ利用できます',
    });
  });

  it('連携済みユーザーには本人の公開済みシフトだけを集計して返す', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T03:00:00Z'));
    const stId = await seedShiftType('終日');
    const me = await seedInstructor('山田', '太郎');
    const other = await seedInstructor('鈴木', '花子');
    const token = await seedToken({ role: 'MEMBER', instructorId: me });
    const db = createDb(env.DB);
    const [ownPublished, ownDraft, otherPublished] = await db
      .insert(shifts)
      .values([
        {
          date: new Date('2026-12-10T00:00:00Z'),
          departmentCode: 'ski',
          shiftTypeId: stId,
          status: 'PUBLISHED',
        },
        {
          date: new Date('2026-12-11T00:00:00Z'),
          departmentCode: 'ski',
          shiftTypeId: stId,
          status: 'DRAFT',
        },
        {
          date: new Date('2026-12-12T00:00:00Z'),
          departmentCode: 'ski',
          shiftTypeId: stId,
          status: 'PUBLISHED',
        },
      ])
      .returning();
    if (!ownPublished || !ownDraft || !otherPublished) throw new Error('シフト作成失敗');
    await db.insert(shiftAssignments).values([
      { shiftId: ownPublished.id, instructorId: me },
      { shiftId: ownDraft.id, instructorId: me },
      { shiftId: otherPublished.id, instructorId: other },
    ]);

    const res = await app.request(
      '/api/shifts/me/season-stats',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      summary: {
        currentMonthWorkDays: 1,
        previousMonthWorkDays: 0,
        currentSeasonWorkDays: 1,
        previousSeasonToDateWorkDays: 0,
        previousSeasonWorkDays: 0,
        currentSeasonRange: { from: '2026-09-01', to: '2027-08-31' },
        previousSeasonRange: { from: '2025-09-01', to: '2026-08-31' },
      },
      monthlyTrend: [
        { month: '2026-09', workDays: 0 },
        { month: '2026-10', workDays: 0 },
        { month: '2026-11', workDays: 0 },
        { month: '2026-12', workDays: 1 },
        { month: '2027-01', workDays: 0 },
        { month: '2027-02', workDays: 0 },
        { month: '2027-03', workDays: 0 },
        { month: '2027-04', workDays: 0 },
        { month: '2027-05', workDays: 0 },
        { month: '2027-06', workDays: 0 },
        { month: '2027-07', workDays: 0 },
        { month: '2027-08', workDays: 0 },
      ],
      breakdown: [{ departmentCode: 'ski', shiftTypeId: stId, shiftTypeName: '終日', count: 1 }],
    });
  });

  it('JST 午前0時（UTC 8月31日 15:00）を境に今シーズンの範囲が切り替わる', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 境界の1ms 前に設定してからトークンを発行する
    vi.setSystemTime(new Date('2026-08-31T14:59:59.999Z'));
    const me = await seedInstructor('山田', '太郎');
    const token = await seedToken({ role: 'MEMBER', instructorId: me });

    const before = await app.request(
      '/api/shifts/me/season-stats',
      authHeader(token, { json: true }),
      envWith({}),
    );
    const beforeBody = await before.json();

    vi.setSystemTime(new Date('2026-08-31T15:00:00.000Z'));
    const after = await app.request(
      '/api/shifts/me/season-stats',
      authHeader(token, { json: true }),
      envWith({}),
    );
    const afterBody = await after.json();

    expect(before.status).toBe(200);
    expect(beforeBody).toMatchObject({
      summary: { currentSeasonRange: { from: '2025-09-01', to: '2026-08-31' } },
    });
    expect(after.status).toBe(200);
    expect(afterBody).toMatchObject({
      summary: {
        currentSeasonRange: { from: '2026-09-01', to: '2027-08-31' },
        previousSeasonRange: { from: '2025-09-01', to: '2026-08-31' },
      },
    });
  });
});
