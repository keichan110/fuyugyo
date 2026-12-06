import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  instructorCertificationSchema,
  instructorListSchema,
  instructorSchema,
  instructorWithCertificationsSchema,
  linkedInstructorSchema,
} from '../src/features/instructors/schema';
import app from '../src/index';
import { createDb } from '../src/server/db/client';
import {
  certifications,
  instructorCertifications,
  instructors,
  users,
} from '../src/server/db/schema';
import type { Env } from '../src/server/types';
import { authHeader, seedToken } from './fixtures/auth';

/**
 * Instructor CRUD・M:N の統合テスト（実 D1）。
 * Hono の HTTP 境界 × 実 D1 を継ぎ目として CRUD 操作を検証する。
 */

function envWith(overrides: Partial<Env>): Env {
  return { ...(env as unknown as Env), ...overrides };
}

function authJsonRequest(token: string, body: unknown): RequestInit {
  return { ...authHeader(token, { json: true }), body: JSON.stringify(body) };
}

async function seedManagerToken(): Promise<string> {
  return seedToken({ role: 'MANAGER', displayName: 'テストマネージャー' });
}

async function seedMemberToken(): Promise<string> {
  return seedToken({ role: 'MEMBER', displayName: 'テストメンバー' });
}

async function seedDepartment(name = 'スキー'): Promise<string> {
  return name.includes('スノ') ? 'snowboard' : 'ski';
}

async function seedCertification(departmentCode: string, name = 'スキー指導員'): Promise<string> {
  const db = createDb(env.DB);
  const [cert] = await db
    .insert(certifications)
    .values({
      departmentCode,
      name,
      shortName: '指導員',
      organization: '全日本スキー連盟',
      isActive: true,
    })
    .returning();
  if (!cert) throw new Error('seedCertification: insert failed');
  return cert.id;
}

async function seedInstructor(
  lastName = '山田',
  firstName = '太郎',
  status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE',
  notes: string | null = null,
): Promise<string> {
  const db = createDb(env.DB);
  const [inst] = await db
    .insert(instructors)
    .values({ lastName, firstName, status, notes })
    .returning();
  if (!inst) throw new Error('seedInstructor: insert failed');
  return inst.id;
}

/** 備考（notes）を読めるロール。it.each でロールごとに同じ検証を回すために使う */
const NOTES_READER_ROLES: readonly ('MANAGER' | 'ADMIN')[] = ['MANAGER', 'ADMIN'];

beforeEach(async () => {
  const db = createDb(env.DB);
  // 外部キー依存順に削除する
  await db.delete(instructorCertifications);
  await db.delete(certifications);
  await db.delete(instructors);
  await db.delete(users);
});

// ─── GET /api/instructors ─────────────────────────────────────────────────────

describe('GET /api/instructors', () => {
  it('未認証は 401 を返す', async () => {
    const res = await app.request('/api/instructors', {}, envWith({}));
    expect(res.status).toBe(401);
  });

  it('インストラクターが0件のとき空配列を返す', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorListSchema.parse(await res.json());
    expect(body).toHaveLength(0);
  });

  it('ACTIVE インストラクターのみ返す（デフォルト）', async () => {
    await seedInstructor('山田', '太郎', 'ACTIVE');
    await seedInstructor('鈴木', '花子', 'INACTIVE');

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorListSchema.parse(await res.json());
    expect(body).toHaveLength(1);
    expect(body[0]?.lastName).toBe('山田');
  });

  it('status=INACTIVE で非アクティブのみ返す', async () => {
    await seedInstructor('山田', '太郎', 'ACTIVE');
    await seedInstructor('鈴木', '花子', 'INACTIVE');

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors?status=INACTIVE',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorListSchema.parse(await res.json());
    expect(body).toHaveLength(1);
    expect(body[0]?.lastName).toBe('鈴木');
  });

  it('割り当て済みの Certification がバッジ情報として含まれる', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();

    const db = createDb(env.DB);
    await db.insert(instructorCertifications).values({ instructorId, certificationId: certId });

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorListSchema.parse(await res.json());
    expect(body).toHaveLength(1);
    expect(body[0]?.certifications).toHaveLength(1);
    expect(body[0]?.certifications[0]).toMatchObject({
      id: certId,
      name: 'スキー指導員',
      shortName: '指導員',
      isActive: true,
    });
  });

  it('Certification 未割り当てのインストラクターは空配列を返す', async () => {
    await seedInstructor();

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorListSchema.parse(await res.json());
    expect(body).toHaveLength(1);
    expect(body[0]?.certifications).toEqual([]);
  });

  it('無効化された Certification も isActive: false で含まれる', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();

    const db = createDb(env.DB);
    await db.insert(instructorCertifications).values({ instructorId, certificationId: certId });
    await db.update(certifications).set({ isActive: false }).where(eq(certifications.id, certId));

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorListSchema.parse(await res.json());
    expect(body[0]?.certifications[0]?.isActive).toBe(false);
  });

  it('MEMBER（紐付けあり）は 403 を返す', async () => {
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId });
    const res = await app.request('/api/instructors', authHeader(token), envWith({}));
    expect(res.status).toBe(403);
  });

  it.each(NOTES_READER_ROLES)('%s は一覧で notes の値を取得できる', async (role) => {
    await seedInstructor('山田', '太郎', 'ACTIVE', '内部メモ');
    const token = await seedToken({ role });
    const res = await app.request('/api/instructors', authHeader(token), envWith({}));

    expect(res.status).toBe(200);
    const body = instructorListSchema.parse(await res.json());
    expect(body[0]?.notes).toBe('内部メモ');
  });
});

// ─── GET /api/instructors/:id ─────────────────────────────────────────────────

describe('GET /api/instructors/:id', () => {
  it('存在するインストラクターを Certification 一覧付きで返す', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();

    const db = createDb(env.DB);
    await db.insert(instructorCertifications).values({ instructorId, certificationId: certId });

    const token = await seedManagerToken();
    const res = await app.request(
      `/api/instructors/${instructorId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorWithCertificationsSchema.parse(await res.json());
    expect(body.id).toBe(instructorId);
    expect(body.lastName).toBe('山田');
    expect(body.certifications).toHaveLength(1);
    expect(body.certifications[0]?.certificationId).toBe(certId);
  });

  it('存在しない ID は 404 を返す', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors/nonexistent-id',
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Instructor not found' });
  });

  it('MEMBER が他人のインストラクターを取得すると 403 を返す', async () => {
    const ownId = await seedInstructor('山田', '太郎');
    const otherId = await seedInstructor('鈴木', '花子', 'ACTIVE', '内部メモ');
    const token = await seedToken({ role: 'MEMBER', instructorId: ownId });
    const res = await app.request(`/api/instructors/${otherId}`, authHeader(token), envWith({}));
    expect(res.status).toBe(403);
  });

  it('MEMBER が存在しない ID を取得しても 404 ではなく 403 を返す', async () => {
    const ownId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER', instructorId: ownId });
    const res = await app.request(
      '/api/instructors/nonexistent-id',
      authHeader(token),
      envWith({}),
    );
    expect(res.status).toBe(403);
  });

  it('未連携の MEMBER は 403 を返す', async () => {
    const instructorId = await seedInstructor();
    const token = await seedToken({ role: 'MEMBER' });
    const res = await app.request(
      `/api/instructors/${instructorId}`,
      authHeader(token),
      envWith({}),
    );
    expect(res.status).toBe(403);
  });

  it('MEMBER は自分のインストラクターを notes なしで取得できる', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor('山田', '太郎', 'ACTIVE', '内部メモ');
    const db = createDb(env.DB);
    await db.insert(instructorCertifications).values({ instructorId, certificationId: certId });

    const token = await seedToken({ role: 'MEMBER', instructorId });
    const res = await app.request(
      `/api/instructors/${instructorId}`,
      authHeader(token),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const json: unknown = await res.json();
    const body = linkedInstructorSchema.parse(json);
    expect(body.id).toBe(instructorId);
    expect(body.lastName).toBe('山田');
    expect(body.certifications).toHaveLength(1);
    expect('notes' in body).toBe(false);
    expect(JSON.stringify(json)).not.toContain('内部メモ');
    expect(typeof json === 'object' && json !== null && 'notes' in json).toBe(false);
  });

  it.each(NOTES_READER_ROLES)(
    '%s は他人のインストラクターを notes 付きで取得できる',
    async (role) => {
      const instructorId = await seedInstructor('山田', '太郎', 'ACTIVE', '内部メモ');
      const token = await seedToken({ role });
      const res = await app.request(
        `/api/instructors/${instructorId}`,
        authHeader(token),
        envWith({}),
      );

      expect(res.status).toBe(200);
      const body = instructorWithCertificationsSchema.parse(await res.json());
      expect(body.notes).toBe('内部メモ');
    },
  );
});

// ─── POST /api/instructors ───────────────────────────────────────────────────

describe('POST /api/instructors', () => {
  it('MEMBER は 403 で拒否される', async () => {
    const token = await seedMemberToken();
    const res = await app.request(
      '/api/instructors',
      {
        method: 'POST',
        ...authJsonRequest(token, { lastName: '山田', firstName: '太郎' }),
      },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });

  it('MANAGER はインストラクターを作成できる', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors',
      {
        method: 'POST',
        ...authJsonRequest(token, {
          lastName: '山田',
          firstName: '太郎',
          lastNameKana: 'ヤマダ',
          firstNameKana: 'タロウ',
          notes: 'テスト備考',
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(201);
    const body = instructorSchema.parse(await res.json());
    expect(body.lastName).toBe('山田');
    expect(body.firstName).toBe('太郎');
    expect(body.lastNameKana).toBe('ヤマダ');
    expect(body.firstNameKana).toBe('タロウ');
    expect(body.notes).toBe('テスト備考');
    expect(body.status).toBe('ACTIVE');
  });

  it('バリデーションエラー（姓が空）は 400 を返す', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors',
      { method: 'POST', ...authJsonRequest(token, { lastName: '', firstName: '太郎' }) },
      envWith({}),
    );
    expect(res.status).toBe(400);
  });
});

// ─── PATCH /api/instructors/:id ──────────────────────────────────────────────

describe('PATCH /api/instructors/:id', () => {
  it('姓名・カナ・備考を更新できる', async () => {
    const instructorId = await seedInstructor();
    const token = await seedManagerToken();

    const res = await app.request(
      `/api/instructors/${instructorId}`,
      {
        method: 'PATCH',
        ...authJsonRequest(token, {
          lastName: '佐藤',
          firstName: '二郎',
          lastNameKana: 'サトウ',
          firstNameKana: 'ジロウ',
          notes: '更新済み',
        }),
      },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorSchema.parse(await res.json());
    expect(body.lastName).toBe('佐藤');
    expect(body.firstName).toBe('二郎');
    expect(body.lastNameKana).toBe('サトウ');
    expect(body.firstNameKana).toBe('ジロウ');
    expect(body.notes).toBe('更新済み');
  });

  it('存在しない ID は 404 を返す', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors/nonexistent-id',
      { method: 'PATCH', ...authJsonRequest(token, { lastName: '変更後' }) },
      envWith({}),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Instructor not found' });
  });

  it('更新フィールドが1つもない空ボディは 400 を返す', async () => {
    const instructorId = await seedInstructor();
    const token = await seedManagerToken();
    const res = await app.request(
      `/api/instructors/${instructorId}`,
      { method: 'PATCH', ...authJsonRequest(token, {}) },
      envWith({}),
    );
    expect(res.status).toBe(400);
  });

  it('MEMBER は 403 で拒否される', async () => {
    const instructorId = await seedInstructor();
    const token = await seedMemberToken();
    const res = await app.request(
      `/api/instructors/${instructorId}`,
      { method: 'PATCH', ...authJsonRequest(token, { lastName: '変更後' }) },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });
});

// ─── POST /api/instructors/:id/change-status ─────────────────────────────────

describe('POST /api/instructors/:id/change-status', () => {
  it('ACTIVE から INACTIVE に変更できる', async () => {
    const instructorId = await seedInstructor('山田', '太郎', 'ACTIVE');
    const token = await seedManagerToken();

    const res = await app.request(
      `/api/instructors/${instructorId}/change-status`,
      { method: 'POST', ...authJsonRequest(token, { status: 'INACTIVE' }) },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorSchema.parse(await res.json());
    expect(body.status).toBe('INACTIVE');
  });

  it('INACTIVE から ACTIVE に変更できる', async () => {
    const instructorId = await seedInstructor('山田', '太郎', 'INACTIVE');
    const token = await seedManagerToken();

    const res = await app.request(
      `/api/instructors/${instructorId}/change-status`,
      { method: 'POST', ...authJsonRequest(token, { status: 'ACTIVE' }) },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = instructorSchema.parse(await res.json());
    expect(body.status).toBe('ACTIVE');
  });

  it('不正なステータス値は 400 を返す', async () => {
    const instructorId = await seedInstructor();
    const token = await seedManagerToken();

    const res = await app.request(
      `/api/instructors/${instructorId}/change-status`,
      { method: 'POST', ...authJsonRequest(token, { status: 'INVALID' }) },
      envWith({}),
    );
    expect(res.status).toBe(400);
  });

  it('存在しない ID は 404 を返す', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/instructors/nonexistent-id/change-status',
      { method: 'POST', ...authJsonRequest(token, { status: 'INACTIVE' }) },
      envWith({}),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'Instructor not found' });
  });
});

// ─── POST /api/instructors/:id/certifications（割り当て） ──────────────────────

describe('POST /api/instructors/:id/certifications', () => {
  it('Certification を割り当てられる', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();
    const token = await seedManagerToken();

    const res = await app.request(
      `/api/instructors/${instructorId}/certifications`,
      { method: 'POST', ...authJsonRequest(token, { certificationId: certId }) },
      envWith({}),
    );

    expect(res.status).toBe(201);
    const body = instructorCertificationSchema.parse(await res.json());
    expect(body.instructorId).toBe(instructorId);
    expect(body.certificationId).toBe(certId);
  });

  it('同一 Certification を二重に割り当てると 409 を返す（ユニーク制約）', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();
    const token = await seedManagerToken();

    await app.request(
      `/api/instructors/${instructorId}/certifications`,
      { method: 'POST', ...authJsonRequest(token, { certificationId: certId }) },
      envWith({}),
    );

    const res = await app.request(
      `/api/instructors/${instructorId}/certifications`,
      { method: 'POST', ...authJsonRequest(token, { certificationId: certId }) },
      envWith({}),
    );
    expect(res.status).toBe(409);
  });

  it('存在しない Instructor への割り当ては 404 を返す', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const token = await seedManagerToken();

    const res = await app.request(
      '/api/instructors/nonexistent-id/certifications',
      { method: 'POST', ...authJsonRequest(token, { certificationId: certId }) },
      envWith({}),
    );
    expect(res.status).toBe(404);
    expect(await createDb(env.DB).select().from(instructorCertifications)).toEqual([]);
  });

  it('存在しない Certification への割り当ては 404 を返す', async () => {
    const instructorId = await seedInstructor();
    const token = await seedManagerToken();

    const res = await app.request(
      `/api/instructors/${instructorId}/certifications`,
      {
        method: 'POST',
        ...authJsonRequest(token, { certificationId: 'nonexistent-cert-id' }),
      },
      envWith({}),
    );
    expect(res.status).toBe(404);
    expect(await createDb(env.DB).select().from(instructorCertifications)).toEqual([]);
  });

  it('MEMBER は 403 で拒否される', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();
    const token = await seedMemberToken();

    const res = await app.request(
      `/api/instructors/${instructorId}/certifications`,
      { method: 'POST', ...authJsonRequest(token, { certificationId: certId }) },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });
});

// ─── DELETE /api/instructors/:id/certifications/:certId（解除） ────────────────

describe('DELETE /api/instructors/:id/certifications/:certId', () => {
  it('Certification を解除できる', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();
    const db = createDb(env.DB);
    await db.insert(instructorCertifications).values({ instructorId, certificationId: certId });

    const token = await seedManagerToken();
    const res = await app.request(
      `/api/instructors/${instructorId}/certifications/${certId}`,
      { method: 'DELETE', ...authHeader(token, { json: true }) },
      envWith({}),
    );
    expect(res.status).toBe(200);

    // 解除後は再度 GET /:id で certifications が空になる
    const detailRes = await app.request(
      `/api/instructors/${instructorId}`,
      authHeader(token, { json: true }),
      envWith({}),
    );
    const detail = instructorWithCertificationsSchema.parse(await detailRes.json());
    expect(detail.certifications).toHaveLength(0);
  });

  it('存在しない割り当ては 404 を返し、既存の別の割り当てを消さない', async () => {
    const deptId = await seedDepartment();
    const keptCertId = await seedCertification(deptId);
    const instructorId = await seedInstructor();
    await createDb(env.DB)
      .insert(instructorCertifications)
      .values({ instructorId, certificationId: keptCertId });
    const before = await createDb(env.DB).select().from(instructorCertifications);
    const token = await seedManagerToken();

    const res = await app.request(
      `/api/instructors/${instructorId}/certifications/nonexistent-cert-id`,
      { method: 'DELETE', ...authHeader(token, { json: true }) },
      envWith({}),
    );
    expect(res.status).toBe(404);
    expect(await createDb(env.DB).select().from(instructorCertifications)).toEqual(before);
  });

  it('MEMBER は 403 で拒否される', async () => {
    const deptId = await seedDepartment();
    const certId = await seedCertification(deptId);
    const instructorId = await seedInstructor();
    const db = createDb(env.DB);
    await db.insert(instructorCertifications).values({ instructorId, certificationId: certId });

    const token = await seedMemberToken();
    const res = await app.request(
      `/api/instructors/${instructorId}/certifications/${certId}`,
      { method: 'DELETE', ...authHeader(token, { json: true }) },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });
});
