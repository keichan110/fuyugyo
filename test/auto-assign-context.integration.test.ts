import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';

import { autoAssignContextSchema } from '../src/features/shifts/schema';
import app from '../src/index';
import { createDb } from '../src/server/db/client';
import {
  certificationRequirements,
  certifications,
  departmentShiftTypes,
  instructorAvailabilities,
  instructorCertifications,
  instructors,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '../src/server/db/schema';
import type { Env } from '../src/server/types';
import { authHeader, seedToken as seedUserJwt } from './fixtures/auth';

function envWith(overrides: Partial<Env>): Env {
  return { ...(env as unknown as Env), ...overrides };
}

function date(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

async function seedToken(role: 'MANAGER' | 'MEMBER'): Promise<string> {
  return seedUserJwt({ role, displayName: role });
}

beforeEach(async () => {
  const db = createDb(env.DB);
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db.delete(instructorAvailabilities);
  await db.delete(instructorCertifications);
  await db.delete(certificationRequirements);
  await db.delete(departmentShiftTypes);
  await db.delete(certifications);
  await db.delete(instructors);
  await db.delete(shiftTypes);
  await db.delete(users);
});

describe('GET /api/shifts/auto-assign-context', () => {
  it('候補・資格・優先段・可用性と月外を含む既存割当を集約する', async () => {
    const db = createDb(env.DB);
    const [shiftType] = await db.insert(shiftTypes).values({ name: '午前' }).returning();
    const [frame] = await db
      .insert(departmentShiftTypes)
      .values({ departmentCode: 'ski', shiftTypeId: shiftType!.id, sortOrder: 1 })
      .returning();
    const [certification] = await db
      .insert(certifications)
      .values({ departmentCode: 'ski', name: '指導員', shortName: '指導員', organization: '連盟' })
      .returning();
    const [candidate] = await db
      .insert(instructors)
      .values({ lastName: '候補', firstName: '太郎', status: 'ACTIVE' })
      .returning();
    const [inactive] = await db
      .insert(instructors)
      .values({ lastName: '休止', firstName: '次郎', status: 'INACTIVE' })
      .returning();
    await db.insert(certificationRequirements).values({
      departmentShiftTypeId: frame!.id,
      certificationId: certification!.id,
      tierRank: 1,
    });
    await db.insert(instructorCertifications).values([
      { instructorId: candidate!.id, certificationId: certification!.id },
      { instructorId: inactive!.id, certificationId: certification!.id },
    ]);
    await db.insert(users).values({
      lineUserId: `line-${crypto.randomUUID()}`,
      displayName: '候補本人',
      role: 'MEMBER',
      isActive: true,
      instructorId: candidate!.id,
    });
    await db.insert(instructorAvailabilities).values({
      instructorId: candidate!.id,
      date: date('2026-01-12'),
      type: 'UNAVAILABLE',
      note: '私用',
    });
    const [inMonthShift, outsideShift] = await db
      .insert(shifts)
      .values([
        { date: date('2026-01-12'), departmentCode: 'ski', shiftTypeId: shiftType!.id },
        { date: date('2025-12-31'), departmentCode: 'snowboard', shiftTypeId: shiftType!.id },
      ])
      .returning();
    await db.insert(shiftAssignments).values([
      { shiftId: inMonthShift!.id, instructorId: candidate!.id },
      { shiftId: outsideShift!.id, instructorId: candidate!.id },
    ]);

    const token = await seedToken('MANAGER');
    const res = await app.request(
      '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
      authHeader(token),
      envWith({}),
    );

    expect(res.status).toBe(200);
    expect(autoAssignContextSchema.parse(await res.json())).toEqual({
      publishedSlots: [],
      requiredSlots: [],
      staffedSlots: [{ date: '2026-01-12', shiftTypeId: shiftType!.id }],
      departmentWorkDays: [{ instructorId: candidate!.id, date: '2026-01-12' }],
      departmentCode: 'ski',
      period: { from: '2026-01-01', to: '2026-01-31' },
      instructors: [
        {
          id: candidate!.id,
          displayName: '候補 太郎',
          certificationIds: [certification!.id],
          availabilityStatus: 'SUBMITTED',
        },
      ],
      frames: [
        {
          shiftTypeId: shiftType!.id,
          certificationTiers: [
            {
              certificationId: certification!.id,
              tierRank: 1,
              shortName: certification!.shortName,
            },
          ],
          eligibleInstructorIds: [candidate!.id],
        },
      ],
      availabilities: [
        { instructorId: candidate!.id, date: '2026-01-12', type: 'UNAVAILABLE', note: '私用' },
      ],
      existingAssignments: [
        {
          date: '2025-12-31',
          departmentCode: 'snowboard',
          shiftTypeId: shiftType!.id,
          instructorIds: [candidate!.id],
        },
        {
          date: '2026-01-12',
          departmentCode: 'ski',
          shiftTypeId: shiftType!.id,
          instructorIds: [candidate!.id],
        },
      ],
    });
  });

  it('MANAGER 未満を拒否し、不正な期間を拒否する', async () => {
    const memberToken = await seedToken('MEMBER');
    const managerToken = await seedToken('MANAGER');
    const [member, invalid] = await Promise.all([
      app.request(
        '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
        authHeader(memberToken),
        envWith({}),
      ),
      app.request(
        '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-02-01&to=2026-01-31',
        authHeader(managerToken),
        envWith({}),
      ),
    ]);
    expect(member.status).toBe(403);
    expect(invalid.status).toBe(400);
  });

  it('連携済みで申告のない候補と、未連携の候補を区別する', async () => {
    const db = createDb(env.DB);
    const [certification] = await db
      .insert(certifications)
      .values({ departmentCode: 'ski', name: '指導員', shortName: '指導員', organization: '連盟' })
      .returning();
    const [linked, unlinked] = await db
      .insert(instructors)
      .values([
        { lastName: '連携', firstName: '太郎', status: 'ACTIVE' },
        { lastName: '未連携', firstName: '次郎', status: 'ACTIVE' },
      ])
      .returning();
    await db.insert(instructorCertifications).values([
      { instructorId: linked!.id, certificationId: certification!.id },
      { instructorId: unlinked!.id, certificationId: certification!.id },
    ]);
    await db.insert(users).values({
      lineUserId: `line-${crypto.randomUUID()}`,
      displayName: '連携済み本人',
      role: 'MEMBER',
      isActive: true,
      instructorId: linked!.id,
    });

    const token = await seedToken('MANAGER');
    const res = await app.request(
      '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
      authHeader(token),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const context = autoAssignContextSchema.parse(await res.json());
    expect(
      new Map(
        context.instructors.map((instructor) => [instructor.id, instructor.availabilityStatus]),
      ),
    ).toEqual(
      new Map([
        [linked!.id, 'NOT_SUBMITTED'],
        [unlinked!.id, 'NOT_LINKED'],
      ]),
    );
  });

  it('勤務可の申告を availabilities に含め、申告済みとして扱う', async () => {
    const db = createDb(env.DB);
    const [certification] = await db
      .insert(certifications)
      .values({ departmentCode: 'ski', name: '指導員', shortName: '指導員', organization: '連盟' })
      .returning();
    const [linked] = await db
      .insert(instructors)
      .values({ lastName: '連携', firstName: '太郎', status: 'ACTIVE' })
      .returning();
    await db
      .insert(instructorCertifications)
      .values({ instructorId: linked!.id, certificationId: certification!.id });
    await db.insert(users).values({
      lineUserId: `line-${crypto.randomUUID()}`,
      displayName: '連携済み本人',
      role: 'MEMBER',
      isActive: true,
      instructorId: linked!.id,
    });
    await db.insert(instructorAvailabilities).values({
      instructorId: linked!.id,
      date: date('2026-01-12'),
      type: 'AVAILABLE',
      note: null,
    });

    const token = await seedToken('MANAGER');
    const res = await app.request(
      '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
      authHeader(token),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const context = autoAssignContextSchema.parse(await res.json());
    expect(context.instructors.map((instructor) => instructor.availabilityStatus)).toEqual([
      'SUBMITTED',
    ]);
    expect(context.availabilities).toEqual([
      { instructorId: linked!.id, date: '2026-01-12', type: 'AVAILABLE', note: null },
    ]);
  });

  it('申告があっても未連携の候補は NOT_LINKED を優先する', async () => {
    const db = createDb(env.DB);
    const [certification] = await db
      .insert(certifications)
      .values({ departmentCode: 'ski', name: '指導員', shortName: '指導員', organization: '連盟' })
      .returning();
    const [unlinked] = await db
      .insert(instructors)
      .values({ lastName: '未連携', firstName: '太郎', status: 'ACTIVE' })
      .returning();
    await db
      .insert(instructorCertifications)
      .values({ instructorId: unlinked!.id, certificationId: certification!.id });
    await db.insert(instructorAvailabilities).values({
      instructorId: unlinked!.id,
      date: date('2026-01-12'),
      type: 'AVAILABLE',
      note: null,
    });

    const token = await seedToken('MANAGER');
    const res = await app.request(
      '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
      authHeader(token),
      envWith({}),
    );

    const context = autoAssignContextSchema.parse(await res.json());
    expect(context.instructors.map((instructor) => instructor.availabilityStatus)).toEqual([
      'NOT_LINKED',
    ]);
  });

  it('候補がゼロでも期間内の他部門の公開枠を返し、下書きと範囲外は除く', async () => {
    const db = createDb(env.DB);
    const [shiftType] = await db.insert(shiftTypes).values({ name: '午前' }).returning();
    await db.insert(shifts).values([
      {
        date: date('2026-01-10'),
        departmentCode: 'snowboard',
        shiftTypeId: shiftType!.id,
        status: 'PUBLISHED',
      },
      {
        date: date('2026-01-11'),
        departmentCode: 'snowboard',
        shiftTypeId: shiftType!.id,
        status: 'DRAFT',
      },
      {
        date: date('2026-02-01'),
        departmentCode: 'snowboard',
        shiftTypeId: shiftType!.id,
        status: 'PUBLISHED',
      },
    ]);

    const token = await seedToken('MANAGER');
    const res = await app.request(
      '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
      authHeader(token),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const context = autoAssignContextSchema.parse(await res.json());
    expect(context.instructors).toEqual([]);
    expect(context.existingAssignments).toEqual([]);
    expect(context.publishedSlots).toEqual([
      { date: '2026-01-10', departmentCode: 'snowboard', shiftTypeId: shiftType!.id },
    ]);
  });

  it('稼働日の枠は候補外の配置と必要人数のみを含み、空枠・別部門・別シーズンを除く', async () => {
    const db = createDb(env.DB);
    const [shiftType, otherType] = await db
      .insert(shiftTypes)
      .values([{ name: '午前' }, { name: '団体' }])
      .returning();
    // 資格を持たないので、自動割当の候補には入らない。
    const [outsider] = await db
      .insert(instructors)
      .values({ lastName: '候補外', firstName: '太郎', status: 'INACTIVE' })
      .returning();
    const shift = (
      value: string,
      overrides: Partial<typeof shifts.$inferInsert> = {},
    ): typeof shifts.$inferInsert => ({
      date: date(value),
      departmentCode: 'ski',
      shiftTypeId: shiftType!.id,
      ...overrides,
    });
    const created = await db
      .insert(shifts)
      .values([
        shift('2025-09-01', { requiredCount: 1 }),
        shift('2025-12-20'),
        shift('2026-01-05', { requiredCount: 2, status: 'PUBLISHED' }),
        shift('2026-01-06', { requiredCount: 0 }),
        shift('2026-01-07', { description: '備考だけ' }),
        shift('2026-01-08', { departmentCode: 'snowboard', requiredCount: 2 }),
        shift('2025-08-31', { requiredCount: 2 }),
        shift('2026-09-01', { requiredCount: 2 }),
        shift('2026-08-31', { shiftTypeId: otherType!.id, requiredCount: 1 }),
      ])
      .returning();
    const staffed = created.filter((row) =>
      [date('2025-12-20').getTime(), date('2026-01-05').getTime()].includes(row.date.getTime()),
    );
    await db
      .insert(shiftAssignments)
      .values(staffed.map((row) => ({ shiftId: row.id, instructorId: outsider!.id })));

    const token = await seedToken('MANAGER');
    const res = await app.request(
      '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
      authHeader(token),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const context = autoAssignContextSchema.parse(await res.json());
    const sorted = (slots: typeof context.requiredSlots) =>
      slots.map((slot) => `${slot.date}:${slot.shiftTypeId}`).sort();
    expect(context.instructors).toEqual([]);
    expect(sorted(context.requiredSlots)).toEqual([
      `2025-09-01:${shiftType!.id}`,
      `2026-01-05:${shiftType!.id}`,
      `2026-08-31:${otherType!.id}`,
    ]);
    expect(sorted(context.staffedSlots)).toEqual([
      `2025-12-20:${shiftType!.id}`,
      `2026-01-05:${shiftType!.id}`,
    ]);
    // 候補外の配置者の勤務日も返し、候補向けの既存割当には含めない
    expect(context.departmentWorkDays.sort((a, b) => a.date.localeCompare(b.date))).toEqual([
      { instructorId: outsider!.id, date: '2025-12-20' },
      { instructorId: outsider!.id, date: '2026-01-05' },
    ]);
    expect(context.existingAssignments).toEqual([]);
  });

  it('90 件を跨ぐ候補でも申告と既存割当を入力チャンク分すべて取得する', async () => {
    const db = createDb(env.DB);
    const [shiftType] = await db.insert(shiftTypes).values({ name: '午前' }).returning();
    const [certification] = await db
      .insert(certifications)
      .values({ departmentCode: 'ski', name: '指導員', shortName: '指導員', organization: '連盟' })
      .returning();
    const [shift] = await db
      .insert(shifts)
      .values({ date: date('2026-01-12'), departmentCode: 'ski', shiftTypeId: shiftType!.id })
      .returning();
    // D1 は 1 回の INSERT のバインド上限（100 個）があるため、小さく分割して投入する
    const created: Array<{ id: string }> = [];
    for (let offset = 0; offset < 95; offset += 15) {
      const instructorChunk = await db
        .insert(instructors)
        .values(
          Array.from({ length: Math.min(15, 95 - offset) }, (_, index) => ({
            lastName: `候補${String(offset + index).padStart(3, '0')}`,
            firstName: '太郎',
            status: 'ACTIVE' as const,
          })),
        )
        .returning({ id: instructors.id });
      created.push(...instructorChunk);
      await db.insert(instructorCertifications).values(
        instructorChunk.map((instructor) => ({
          instructorId: instructor.id,
          certificationId: certification!.id,
        })),
      );
      await db.insert(instructorAvailabilities).values(
        instructorChunk.map((instructor) => ({
          instructorId: instructor.id,
          date: date('2026-01-12'),
          type: 'AVAILABLE' as const,
          note: null,
        })),
      );
      await db.insert(shiftAssignments).values(
        instructorChunk.map((instructor) => ({
          shiftId: shift!.id,
          instructorId: instructor.id,
        })),
      );
    }

    const token = await seedToken('MANAGER');
    const res = await app.request(
      '/api/shifts/auto-assign-context?departmentCode=ski&from=2026-01-01&to=2026-01-31',
      authHeader(token),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const context = autoAssignContextSchema.parse(await res.json());
    expect(context.instructors).toHaveLength(95);
    expect(context.availabilities).toHaveLength(95);
    expect(context.existingAssignments).toHaveLength(1);
    expect(new Set(context.existingAssignments[0]?.instructorIds)).toEqual(
      new Set(created.map((instructor) => instructor.id)),
    );
  });

  it('部門の欠落・空文字・期間不正は従来の文言で、期間が有効で部門だけ不正なら共通文言で 400 を返す', async () => {
    const token = await seedToken('MANAGER');
    const legacyMessage = 'departmentCode, from, to を正しい期間で指定してください';
    const commonMessage = 'Invalid department code';
    const request = async (query: string) => {
      const res = await app.request(
        `/api/shifts/auto-assign-context?${query}`,
        authHeader(token),
        envWith({}),
      );
      return { status: res.status, body: await res.json() };
    };

    for (const query of [
      'from=2026-01-01&to=2026-01-31',
      'departmentCode=&from=2026-01-01&to=2026-01-31',
      'departmentCode=invalid&from=2026-13-01&to=2026-01-31',
      'departmentCode=invalid&from=2026-01-01&to=2026-01-01x',
      'departmentCode=invalid&from=2026-02-01&to=2026-01-31',
      'departmentCode=ski&from=2026-02-30&to=2026-03-01',
    ]) {
      expect(await request(query), query).toEqual({
        status: 400,
        body: { message: legacyMessage },
      });
    }
    expect(await request('departmentCode=invalid&from=2026-01-01&to=2026-01-31')).toEqual({
      status: 400,
      body: { message: commonMessage },
    });
  });
});
