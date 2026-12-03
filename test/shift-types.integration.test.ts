import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';

import { shiftTypeListSchema, shiftTypeSchema } from '../src/features/shift-types/schema';
import app from '../src/index';
import { createDb } from '../src/server/db/client';
import { departmentShiftTypes, shiftTypes, users } from '../src/server/db/schema';
import type { Env } from '../src/server/types';
import { authHeader, seedToken } from './fixtures/auth';

/**
 * ShiftType CRUD の統合テスト（実 D1）。
 * Hono の HTTP 境界 × 実 D1 を継ぎ目として、CRUD 操作を検証する。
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

async function seedAdminToken(): Promise<string> {
  return seedToken({ role: 'ADMIN', displayName: 'テスト管理者' });
}

async function seedMemberToken(): Promise<string> {
  return seedToken({ role: 'MEMBER', displayName: 'テストメンバー' });
}

beforeEach(async () => {
  // 各テストを独立させるためデータを全削除する（外部キー依存順に削除）
  const db = createDb(env.DB);
  await db.delete(shiftTypes);
  await db.delete(users);
});

describe('GET /api/shift-types', () => {
  it('未認証は 401 を返す', async () => {
    const res = await app.request('/api/shift-types', {}, envWith({}));
    expect(res.status).toBe(401);
  });

  it('シフト種別が0件のとき空配列を返す', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/shift-types',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = shiftTypeListSchema.parse(await res.json());
    expect(body).toHaveLength(0);
  });

  it('作成済みシフト種別を一覧で返す', async () => {
    const db = createDb(env.DB);
    await db.insert(shiftTypes).values({ name: '終日', isActive: true });
    await db.insert(shiftTypes).values({ name: '午前', isActive: true });

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/shift-types',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = shiftTypeListSchema.parse(await res.json());
    // デフォルトはアクティブのみ
    expect(body).toHaveLength(2);
  });

  it('各種別の可用部門コード集合を返す', async () => {
    const db = createDb(env.DB);
    const [allDepartments, unused] = await db
      .insert(shiftTypes)
      .values([
        { name: '終日', isActive: true },
        { name: '夜間', isActive: true },
      ])
      .returning();
    if (!allDepartments || !unused) throw new Error('insert failed');

    await db.insert(departmentShiftTypes).values([
      { departmentCode: 'ski', shiftTypeId: allDepartments.id, sortOrder: 0 },
      { departmentCode: 'snowboard', shiftTypeId: allDepartments.id, sortOrder: 0 },
    ]);

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/shift-types',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = shiftTypeListSchema.parse(await res.json());
    expect(body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: allDepartments.id,
          availableDepartmentCodes: ['ski', 'snowboard'],
        }),
        expect.objectContaining({ id: unused.id, availableDepartmentCodes: [] }),
      ]),
    );
  });

  it('active=false でアクティブ・非アクティブ両方を返す', async () => {
    const db = createDb(env.DB);
    await db.insert(shiftTypes).values({ name: '終日', isActive: true });
    await db.insert(shiftTypes).values({ name: '廃止種別', isActive: false });

    const token = await seedManagerToken();
    const res = await app.request(
      '/api/shift-types?active=false',
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = shiftTypeListSchema.parse(await res.json());
    expect(body).toHaveLength(2);
  });
});

describe('GET /api/shift-types/:id', () => {
  it('存在するシフト種別を返す', async () => {
    const db = createDb(env.DB);
    const [st] = await db.insert(shiftTypes).values({ name: '終日' }).returning();
    if (!st) throw new Error('insert failed');

    const token = await seedManagerToken();
    const res = await app.request(
      `/api/shift-types/${st.id}`,
      authHeader(token, { json: true }),
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = shiftTypeSchema.parse(await res.json());
    expect(body.id).toBe(st.id);
    expect(body.name).toBe('終日');
    expect(body.isActive).toBe(true);
  });

  it('存在しない ID は 404 を返す', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/shift-types/nonexistent-id',
      authHeader(token, { json: true }),
      envWith({}),
    );
    expect(res.status).toBe(404);
  });
});

describe('POST /api/shift-types', () => {
  it('MEMBER は 403 で拒否される', async () => {
    const token = await seedMemberToken();
    const res = await app.request(
      '/api/shift-types',
      { method: 'POST', ...authJsonRequest(token, { name: '終日' }) },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });

  it('ADMIN はシフト種別を作成できる', async () => {
    const token = await seedAdminToken();
    const res = await app.request(
      '/api/shift-types',
      { method: 'POST', ...authJsonRequest(token, { name: '終日' }) },
      envWith({}),
    );

    expect(res.status).toBe(201);
    const body = shiftTypeSchema.parse(await res.json());
    expect(body.name).toBe('終日');
    expect(body.isActive).toBe(true);
  });

  it('MANAGER は 403 で拒否される', async () => {
    const token = await seedManagerToken();
    const res = await app.request(
      '/api/shift-types',
      { method: 'POST', ...authJsonRequest(token, { name: '終日' }) },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });

  it('バリデーションエラーは 400 を返す', async () => {
    const token = await seedAdminToken();
    const res = await app.request(
      '/api/shift-types',
      { method: 'POST', ...authJsonRequest(token, { name: '' }) },
      envWith({}),
    );
    expect(res.status).toBe(400);
  });
});

describe('PATCH /api/shift-types/:id', () => {
  it('name を更新できる', async () => {
    const db = createDb(env.DB);
    const [st] = await db.insert(shiftTypes).values({ name: '終日' }).returning();
    if (!st) throw new Error('insert failed');

    const token = await seedAdminToken();
    const res = await app.request(
      `/api/shift-types/${st.id}`,
      { method: 'PATCH', ...authJsonRequest(token, { name: '全日' }) },
      envWith({}),
    );

    expect(res.status).toBe(200);
    const body = shiftTypeSchema.parse(await res.json());
    expect(body.name).toBe('全日');
    expect(body.id).toBe(st.id);
  });

  it('存在しない ID は 404 を返す', async () => {
    const token = await seedAdminToken();
    const res = await app.request(
      '/api/shift-types/nonexistent-id',
      { method: 'PATCH', ...authJsonRequest(token, { name: '変更後' }) },
      envWith({}),
    );
    expect(res.status).toBe(404);
  });

  it('空文字の name は 400 を返す', async () => {
    const db = createDb(env.DB);
    const [st] = await db.insert(shiftTypes).values({ name: '終日' }).returning();
    if (!st) throw new Error('insert failed');

    const token = await seedAdminToken();
    const res = await app.request(
      `/api/shift-types/${st.id}`,
      { method: 'PATCH', ...authJsonRequest(token, { name: '' }) },
      envWith({}),
    );
    expect(res.status).toBe(400);
  });

  it('シフト種別を無効にし、再度有効にできる', async () => {
    const db = createDb(env.DB);
    const [st] = await db.insert(shiftTypes).values({ name: '終日', isActive: true }).returning();
    if (!st) throw new Error('insert failed');

    const token = await seedAdminToken();
    const disableRes = await app.request(
      `/api/shift-types/${st.id}`,
      { method: 'PATCH', ...authJsonRequest(token, { isActive: false }) },
      envWith({}),
    );
    expect(disableRes.status).toBe(200);
    expect(shiftTypeSchema.parse(await disableRes.json()).isActive).toBe(false);

    const enableRes = await app.request(
      `/api/shift-types/${st.id}`,
      { method: 'PATCH', ...authJsonRequest(token, { isActive: true }) },
      envWith({}),
    );

    expect(enableRes.status).toBe(200);
    const body = shiftTypeSchema.parse(await enableRes.json());
    expect(body.isActive).toBe(true);
  });

  it('MEMBER は 403 で拒否される', async () => {
    const db = createDb(env.DB);
    const [st] = await db.insert(shiftTypes).values({ name: '終日' }).returning();
    if (!st) throw new Error('insert failed');

    const token = await seedMemberToken();
    const res = await app.request(
      `/api/shift-types/${st.id}`,
      { method: 'PATCH', ...authJsonRequest(token, { name: '変更後' }) },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });

  it('MANAGER は 403 で拒否される', async () => {
    const db = createDb(env.DB);
    const [st] = await db.insert(shiftTypes).values({ name: '終日' }).returning();
    if (!st) throw new Error('insert failed');

    const token = await seedManagerToken();
    const res = await app.request(
      `/api/shift-types/${st.id}`,
      { method: 'PATCH', ...authJsonRequest(token, { name: '変更後' }) },
      envWith({}),
    );
    expect(res.status).toBe(403);
  });
});
