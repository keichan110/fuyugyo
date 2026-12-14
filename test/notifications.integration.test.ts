import { env } from 'cloudflare:test';
import { eq, exists, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  buildNotificationDeletes,
  buildNotificationStatements,
  deleteExpiredNotifications,
} from '../src/features/notifications/api';
import {
  notificationInputSchema,
  notificationListQuerySchema,
  notificationListResponseSchema,
  notificationReadAllResponseSchema,
  notificationReadResponseSchema,
  type NotificationInput,
} from '../src/features/notifications/schema';
import app from '../src/index';
import { signJwt } from '../src/server/auth/jwt';
import { createDb } from '../src/server/db/client';
import { availabilityRequests, notifications, shiftTypes, users } from '../src/server/db/schema';

async function seedUser(): Promise<string> {
  const [user] = await createDb(env.DB)
    .insert(users)
    .values({ lineUserId: `line-${crypto.randomUUID()}`, displayName: 'テスト利用者' })
    .returning();
  if (!user) throw new Error('ユーザー作成失敗');
  return user.id;
}

function notificationFor(
  userId: string,
  overrides: Partial<NotificationInput> = {},
): NotificationInput {
  return {
    type: 'shift-publication',
    userId,
    title: '件名',
    body: '本文',
    actionUrl: '/shifts',
    eventKey: 'event-1',
    ...overrides,
  };
}

async function runBatch(operations: BatchItem<'sqlite'>[]): Promise<void> {
  const [first, ...rest] = operations;
  if (!first) throw new Error('batch が空です');
  await createDb(env.DB).batch([first, ...rest]);
}

async function save(...inputs: NotificationInput[]): Promise<void> {
  await runBatch(buildNotificationStatements(createDb(env.DB), inputs).flat());
}

function selectNotifications() {
  return createDb(env.DB).select().from(notifications);
}

function selectShiftTypeNames() {
  return createDb(env.DB).select({ name: shiftTypes.name }).from(shiftTypes);
}

/** 順序を指定できる固定の通知 ID。`sequence` が大きいほど ID の順で後になる。 */
function notificationId(sequence: number): string {
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}

/** 作成日時と ID を指定して通知を直接入れる。時刻の経過を待たずに同秒の通知を作る。 */
async function insertNotification(
  userId: string,
  sequence: number,
  overrides: Partial<typeof notifications.$inferInsert> = {},
): Promise<string> {
  const id = notificationId(sequence);
  await createDb(env.DB)
    .insert(notifications)
    .values({
      id,
      userId,
      title: `件名${sequence}`,
      body: `本文${sequence}`,
      eventKey: `event-${sequence}`,
      createdAt: new Date('2026-11-01T00:00:00Z'),
      ...overrides,
    });
  return id;
}

async function requestAs(userId: string, path: string, method = 'GET'): Promise<Response> {
  const token = await signJwt(
    { userId, displayName: 'テスト利用者', role: 'MEMBER', isActive: true },
    env.JWT_SECRET,
    env.JWT_EXPIRES_IN,
  );
  return await app.request(
    path,
    { method, headers: { cookie: `auth-token=${token}`, 'sec-fetch-site': 'same-origin' } },
    env,
  );
}

async function listAs(userId: string, query: Record<string, string> = {}) {
  const response = await requestAs(
    userId,
    `/api/notifications/me?${new URLSearchParams(query).toString()}`,
  );
  expect(response.status).toBe(200);
  const page = notificationListResponseSchema.parse(await response.json());
  return { ...page, ids: page.items.map((item) => item.id) };
}

function markReadAs(userId: string, id: string): Promise<Response> {
  return requestAs(userId, `/api/notifications/${id}/read`, 'PUT');
}

/** nextCursor が null になるまで一覧をたどり、ページごとの通知 ID を返す。 */
async function listAllPages(userId: string, query: Record<string, string>): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof listAs>> = await listAs(
      userId,
      cursor === null ? query : { ...query, cursor },
    );
    pages.push(page.ids);
    cursor = page.nextCursor;
    // cursor が進まない不具合で終わらなくならないようにする
    expect(pages.length).toBeLessThanOrEqual(100);
  } while (cursor !== null);
  return pages;
}

beforeEach(async () => {
  const db = createDb(env.DB);
  await db.delete(notifications);
  await db.delete(users);
  await db.delete(shiftTypes);
});

describe('通知の保存', () => {
  it('A2: 同じユーザー・同じ eventKey の再保存は保存済みの内容と日時を変えない', async () => {
    const userId = await seedUser();
    await save(notificationFor(userId));
    // 再保存で上書きされれば必ず差が出るよう、作成日時と既読日時を過去の値にする
    await createDb(env.DB)
      .update(notifications)
      .set({
        createdAt: new Date('2026-01-01T00:00:00Z'),
        readAt: new Date('2026-01-02T00:00:00Z'),
      });
    const saved = await selectNotifications();

    await save(
      notificationFor(userId, { title: '別の件名', body: '別の本文', actionUrl: '/other' }),
    );

    expect(saved).toHaveLength(1);
    expect(await selectNotifications()).toEqual(saved);
  });

  it('A2: 同じ batch 内の重複も先頭の1件だけを保存する', async () => {
    const userId = await seedUser();

    await save(notificationFor(userId), notificationFor(userId, { title: '後の件名' }));

    expect(await selectNotifications()).toMatchObject([{ userId, title: '件名' }]);
  });

  it('A3: 別の eventKey は別の通知になり、同じ eventKey でもユーザーごとに保存する', async () => {
    const first = await seedUser();
    const second = await seedUser();

    await save(
      notificationFor(first),
      notificationFor(first, { eventKey: 'event-2' }),
      notificationFor(second),
    );

    const rows = await selectNotifications();
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => `${row.userId}:${row.eventKey}`).sort()).toEqual(
      [`${first}:event-1`, `${first}:event-2`, `${second}:event-1`].sort(),
    );
  });

  it('渡した値を整形せず保存し、作成日時を入れて未読にする', async () => {
    const userId = await seedUser();
    const input = notificationFor(userId, { title: ' 件名 ', body: '1行目\n2行目\n' });

    await save(input);

    expect(await selectNotifications()).toMatchObject([
      { ...input, createdAt: expect.any(Date), readAt: null },
    ]);
  });

  it('通知がなければ INSERT を組み立てない', () => {
    expect(buildNotificationStatements(createDb(env.DB), [])).toEqual([]);
  });
});

describe('業務更新と同じ batch', () => {
  it('A4: 業務更新と通知の両方を保存する', async () => {
    const db = createDb(env.DB);
    const userId = await seedUser();

    await runBatch([
      db.insert(shiftTypes).values({ name: '業務更新' }),
      ...buildNotificationStatements(db, [notificationFor(userId)]).flat(),
    ]);

    expect(await selectShiftTypeNames()).toEqual([{ name: '業務更新' }]);
    expect(await selectNotifications()).toHaveLength(1);
  });

  it('A4: 宛先が存在しない通知は失敗し、業務更新も残さない', async () => {
    const db = createDb(env.DB);

    await expect(
      runBatch([
        db.insert(shiftTypes).values({ name: '業務更新' }),
        ...buildNotificationStatements(db, [notificationFor(crypto.randomUUID())]).flat(),
      ]),
    ).rejects.toThrow('FOREIGN KEY constraint failed');

    expect(await selectShiftTypeNames()).toEqual([]);
    expect(await selectNotifications()).toEqual([]);
  });

  it('A4: 後の業務更新が失敗したら、先に置いた通知も残さない', async () => {
    const db = createDb(env.DB);
    const userId = await seedUser();
    await db.insert(shiftTypes).values({ id: 'existing', name: '登録済み' });

    await expect(
      runBatch([
        ...buildNotificationStatements(db, [notificationFor(userId)]).flat(),
        db.insert(shiftTypes).values({ id: 'existing', name: '主キー重複' }),
      ]),
    ).rejects.toThrow('UNIQUE constraint failed');

    expect(await selectNotifications()).toEqual([]);
    expect(await selectShiftTypeNames()).toEqual([{ name: '登録済み' }]);
  });

  it('A4: 重複で通知が抑止されても業務更新は確定する', async () => {
    const db = createDb(env.DB);
    const userId = await seedUser();
    await save(notificationFor(userId));

    await runBatch([
      ...buildNotificationStatements(db, [notificationFor(userId)]).flat(),
      db.insert(shiftTypes).values({ name: '業務更新' }),
    ]);

    expect(await selectShiftTypeNames()).toEqual([{ name: '業務更新' }]);
    expect(await selectNotifications()).toHaveLength(1);
  });
});

describe('通知の入力', () => {
  it.each(['/', '/shifts', '/shifts?x=1#y', '/シフト'])(
    'A5: アプリ内パス %j を保存する',
    async (actionUrl) => {
      const userId = await seedUser();

      await save(notificationFor(userId, { actionUrl }));

      expect(await selectNotifications()).toMatchObject([{ actionUrl }]);
    },
  );

  it.each([null, undefined])('A5: actionUrl が %s なら null で保存する', async (actionUrl) => {
    const userId = await seedUser();

    await save(notificationFor(userId, { actionUrl }));

    expect(await selectNotifications()).toMatchObject([{ actionUrl: null }]);
  });

  it.each([
    '',
    'shifts',
    'https://example.com/shifts',
    'javascript:alert(1)',
    '//example.com',
    '/\\example.com',
    '/shifts\\edit',
    ' /shifts',
    '/shifts ',
    '/a b',
    '/\t/example.com',
    '/\n/example.com',
    '/\r/example.com',
    '/a b',
    '/a b',
    '/a　b',
    '/a\u0000b',
    '/a\u001fb',
    '/a\u007fb',
    '/a\u0085b',
    '/a\u009fb',
  ])('A5: actionUrl %j は保存前に例外にする', async (actionUrl) => {
    const userId = await seedUser();

    expect(() =>
      buildNotificationStatements(createDb(env.DB), [notificationFor(userId, { actionUrl })]),
    ).toThrow(z.ZodError);
    expect(await selectNotifications()).toEqual([]);
  });

  describe.each(['title', 'body', 'eventKey'] as const)('%s', (field) => {
    it.each(['', ' ', '\t\n', ' 　'])(`A5: ${field} が %j なら保存前に例外にする`, (value) => {
      expect(() =>
        buildNotificationStatements(createDb(env.DB), [
          notificationFor('user', { [field]: value }),
        ]),
      ).toThrow(z.ZodError);
    });
  });

  it('A5: 1件でも不正なら、他の通知の INSERT も組み立てない', () => {
    expect(() =>
      buildNotificationStatements(createDb(env.DB), [
        notificationFor('user'),
        notificationFor('user', { eventKey: ' ' }),
      ]),
    ).toThrow(z.ZodError);
  });
});

describe('ユーザーの削除と無効化', () => {
  it('A6: ユーザー行を削除すると、そのユーザーの通知だけが消える', async () => {
    const removed = await seedUser();
    const remaining = await seedUser();
    await save(
      notificationFor(removed),
      notificationFor(removed, { eventKey: 'event-2' }),
      notificationFor(remaining),
    );

    await createDb(env.DB).delete(users).where(eq(users.id, removed));

    expect(await selectNotifications()).toMatchObject([{ userId: remaining }]);
  });

  it('A6: ユーザーを無効化しても通知は消えない', async () => {
    const userId = await seedUser();
    await save(notificationFor(userId));
    const saved = await selectNotifications();

    await createDb(env.DB).update(users).set({ isActive: false }).where(eq(users.id, userId));

    expect(await selectNotifications()).toEqual(saved);
  });
});

describe('GET /api/notifications/me', () => {
  it('A7: 本人の通知だけを作成日時・ID の降順で、公開する項目に限って返す', async () => {
    const userId = await seedUser();
    const other = await seedUser();
    // ID の順と作成日時の順が食い違うように入れ、並びの優先順位を区別する
    await insertNotification(userId, 3, { createdAt: new Date('2026-11-01T00:00:00Z') });
    await insertNotification(userId, 1, {
      createdAt: new Date('2026-11-02T00:00:00Z'),
      actionUrl: '/shifts',
      readAt: new Date('2026-11-03T00:00:00Z'),
    });
    await insertNotification(userId, 2, { createdAt: new Date('2026-11-02T00:00:00Z') });
    await insertNotification(other, 4, { createdAt: new Date('2026-11-04T00:00:00Z') });

    const response = await requestAs(userId, '/api/notifications/me');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          id: notificationId(2),
          title: '件名2',
          body: '本文2',
          actionUrl: null,
          createdAt: '2026-11-02T00:00:00.000Z',
          readAt: null,
        },
        {
          id: notificationId(1),
          title: '件名1',
          body: '本文1',
          actionUrl: '/shifts',
          createdAt: '2026-11-02T00:00:00.000Z',
          readAt: '2026-11-03T00:00:00.000Z',
        },
        {
          id: notificationId(3),
          title: '件名3',
          body: '本文3',
          actionUrl: null,
          createdAt: '2026-11-01T00:00:00.000Z',
          readAt: null,
        },
      ],
      nextCursor: null,
      unreadCount: 2,
    });
  });

  it('A7: 通知がなければ空の一覧を返す', async () => {
    const userId = await seedUser();

    expect(await listAs(userId)).toMatchObject({ items: [], nextCursor: null, unreadCount: 0 });
  });

  it('A7: 保存ヘルパーで保存した通知を一覧で返し、その cursor で続きをたどれる', async () => {
    const userId = await seedUser();
    await save(notificationFor(userId), notificationFor(userId, { eventKey: 'event-2' }));

    const pages = await listAllPages(userId, { limit: '1' });

    expect(pages.map((ids) => ids.length)).toEqual([1, 1]);
    expect(new Set(pages.flat()).size).toBe(2);
  });

  it.each([1, 2, 3, 6, 7])(
    'A8: 同秒の通知を含む一覧を limit=%i で欠落・重複なくたどれる',
    async (limit) => {
      const userId = await seedUser();
      const older = new Date('2026-10-31T23:59:59Z');
      const newer = new Date('2026-11-01T00:00:01Z');
      await insertNotification(userId, 9, { createdAt: older });
      for (const sequence of [3, 5, 2, 4]) await insertNotification(userId, sequence);
      await insertNotification(userId, 1, { createdAt: newer });
      const expected = [1, 5, 4, 3, 2, 9].map(notificationId);

      const pages = await listAllPages(userId, { limit: String(limit) });

      expect(pages.flat()).toEqual(expected);
      expect(pages).toHaveLength(Math.ceil(expected.length / limit));
    },
  );

  it.each([
    [{}, 20],
    [{ limit: '1' }, 1],
    [{ limit: '50' }, 50],
  ])('A8: クエリ %j では %i 件を返す', async (query: Record<string, string>, expected) => {
    const userId = await seedUser();
    for (let sequence = 1; sequence <= 51; sequence += 1) {
      await insertNotification(userId, sequence);
    }

    const page = await listAs(userId, query);

    expect(page.items).toHaveLength(expected);
    expect(page.nextCursor).not.toBeNull();
  });

  it('A8: 途中の追加・既読化は、次のページを読んだ時点の状態で反映する', async () => {
    const userId = await seedUser();
    for (const sequence of [1, 2, 3, 4]) await insertNotification(userId, sequence);
    const first = await listAs(userId, { limit: '2' });
    expect(first.ids).toEqual([4, 3].map(notificationId));
    await insertNotification(userId, 5, { createdAt: new Date('2026-11-02T00:00:00Z') });
    expect((await markReadAs(userId, notificationId(2))).status).toBe(200);

    const second = await listAs(userId, { limit: '2', cursor: first.nextCursor ?? '' });

    expect(second.ids).toEqual([2, 1].map(notificationId));
    expect(second.items[0]?.readAt).not.toBeNull();
    expect(second.nextCursor).toBeNull();
    expect(second.unreadCount).toBe(4);
  });

  it('A9: unreadOnly=true は未読だけを返し、false は既読も返す', async () => {
    const userId = await seedUser();
    await insertNotification(userId, 1);
    await insertNotification(userId, 2, { readAt: new Date('2026-11-02T00:00:00Z') });
    await insertNotification(userId, 3);

    expect((await listAs(userId, { unreadOnly: 'true' })).ids).toEqual([3, 1].map(notificationId));
    expect((await listAs(userId, { unreadOnly: 'false' })).ids).toEqual(
      [3, 2, 1].map(notificationId),
    );
  });

  it('A9: 未読だけの一覧は、読んだ末尾の通知を既読にしても続きをたどれる', async () => {
    const userId = await seedUser();
    for (const sequence of [1, 2, 3]) await insertNotification(userId, sequence);
    const first = await listAs(userId, { unreadOnly: 'true', limit: '1' });
    expect((await markReadAs(userId, notificationId(3))).status).toBe(200);

    const rest = await listAs(userId, { unreadOnly: 'true', cursor: first.nextCursor ?? '' });

    expect(rest.ids).toEqual([2, 1].map(notificationId));
  });

  it('A9: unreadCount は limit・cursor・unreadOnly によらず本人の未読総数になる', async () => {
    const userId = await seedUser();
    const other = await seedUser();
    for (const sequence of [1, 2, 3]) await insertNotification(userId, sequence);
    await insertNotification(userId, 4, { readAt: new Date('2026-11-02T00:00:00Z') });
    await insertNotification(other, 5);

    for (const unreadOnly of ['true', 'false']) {
      const first = await listAs(userId, { unreadOnly, limit: '1' });
      const next = await listAs(userId, {
        unreadOnly,
        limit: '1',
        cursor: first.nextCursor ?? '',
      });
      const last = await listAs(userId, { unreadOnly, cursor: `0_${notificationId(1)}` });

      expect(last.items).toEqual([]);
      expect([first.unreadCount, next.unreadCount, last.unreadCount]).toEqual([3, 3, 3]);
    }
  });

  it.each([
    'limit=0',
    'limit=51',
    'limit=1.5',
    'limit=-1',
    'limit=1e1',
    'limit=abc',
    'limit=',
    'limit=1&limit=2',
    'cursor=',
    'cursor=abc',
    'cursor=1793491200',
    'cursor=1793491200_',
    'cursor=1793491200_abc',
    `cursor=_${notificationId(1)}`,
    `cursor=abc_${notificationId(1)}`,
    `cursor=1.5_${notificationId(1)}`,
    `cursor=12345678901_${notificationId(1)}`,
    `cursor=1793491200_${notificationId(1)}_x`,
    'unreadOnly=1',
    'unreadOnly=TRUE',
    'unreadOnly=',
  ])('A10: 不正なクエリ %s は 400', async (query) => {
    const userId = await seedUser();

    const response = await requestAs(userId, `/api/notifications/me?${query}`);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: expect.any(String) });
  });

  it('クエリ検証エラーの本文はスキーマのメッセージと一致する', async () => {
    const userId = await seedUser();
    const response = await requestAs(userId, '/api/notifications/me?limit=abc');
    const expected = notificationListQuerySchema.safeParse({ limit: 'abc' });
    if (expected.success) throw new Error('不正な通知クエリが通過しました');

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: expected.error.message });
  });
});

describe('PUT /api/notifications/:id/read', () => {
  it('A11: 未読の通知を既読にして {id,readAt} を返す', async () => {
    const userId = await seedUser();
    const id = await insertNotification(userId, 1);
    await insertNotification(userId, 2);
    const startedAt = Math.floor(Date.now() / 1000) * 1000;

    const response = await markReadAs(userId, id);

    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    const { readAt } = notificationReadResponseSchema.parse(body);
    expect(body).toEqual({ id, readAt });
    expect(Date.parse(readAt)).toBeGreaterThanOrEqual(startedAt);
    expect(Date.parse(readAt)).toBeLessThanOrEqual(Date.now());
    const page = await listAs(userId);
    expect(page.items.map((item) => item.readAt)).toEqual([null, readAt]);
    expect(page.unreadCount).toBe(1);
  });

  it('A11: 既読済みの通知は 200 で、初回の readAt を保つ', async () => {
    const userId = await seedUser();
    // 再実行で上書きされれば必ず差が出るよう、初回の既読日時を過去の値にする
    const id = await insertNotification(userId, 1, {
      readAt: new Date('2026-01-02T00:00:00Z'),
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await markReadAs(userId, id);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id, readAt: '2026-01-02T00:00:00.000Z' });
    }
  });

  it('A12: 他人の通知と存在しない ID は同じ 404 になり、他人の通知は未読のまま', async () => {
    const userId = await seedUser();
    const other = await seedUser();
    const othersId = await insertNotification(other, 1);
    const saved = await selectNotifications();

    const forOthers = await markReadAs(userId, othersId);
    const forMissing = await markReadAs(userId, notificationId(999));

    expect([forOthers.status, forMissing.status]).toEqual([404, 404]);
    const body = await forOthers.text();
    expect(JSON.parse(body)).toEqual({ message: 'Notification not found' });
    expect(await forMissing.text()).toBe(body);
    expect(await selectNotifications()).toEqual(saved);
  });
});

describe('PUT /api/notifications/me/read-all', () => {
  const readAllAs = (userId: string) => requestAs(userId, '/api/notifications/me/read-all', 'PUT');

  it('未認証は 401 で、通知を変えない', async () => {
    const userId = await seedUser();
    await insertNotification(userId, 1);
    const saved = await selectNotifications();

    const response = await app.request(
      '/api/notifications/me/read-all',
      { method: 'PUT', headers: { 'sec-fetch-site': 'same-origin' } },
      env,
    );

    expect(response.status).toBe(401);
    expect(await selectNotifications()).toEqual(saved);
  });

  it('本人の未読だけを既読にして件数を返し、既読日時と他人の通知は変えない', async () => {
    const userId = await seedUser();
    const other = await seedUser();
    const readAt = new Date('2026-01-02T00:00:00Z');
    await insertNotification(userId, 1);
    await insertNotification(userId, 2);
    await insertNotification(userId, 3, { readAt });
    // 表示中のページ外にある古い未読も対象になる
    await insertNotification(userId, 4, { createdAt: new Date('2020-01-01T00:00:00Z') });
    await insertNotification(other, 5);
    const startedAt = Math.floor(Date.now() / 1000) * 1000;

    const response = await readAllAs(userId);

    expect(response.status).toBe(200);
    expect(notificationReadAllResponseSchema.parse(await response.json())).toEqual({
      updatedCount: 3,
    });
    const own = await listAs(userId);
    expect(own.unreadCount).toBe(0);
    expect(own.items.find((item) => item.id === notificationId(3))?.readAt).toBe(
      readAt.toISOString(),
    );
    for (const item of own.items) {
      expect(Date.parse(item.readAt ?? '')).toBeGreaterThanOrEqual(
        Math.min(startedAt, readAt.getTime()),
      );
    }
    expect((await listAs(other)).unreadCount).toBe(1);
  });

  it('未読が0件でも 200 で updatedCount は 0 になり、再実行しても既読日時は変わらない', async () => {
    const userId = await seedUser();
    await insertNotification(userId, 1);
    expect((await (await readAllAs(userId)).json()) as unknown).toEqual({ updatedCount: 1 });
    const saved = await selectNotifications();

    const response = await readAllAs(userId);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updatedCount: 0 });
    expect(await selectNotifications()).toEqual(saved);
  });

  it('通知が1件もない利用者でも成功する', async () => {
    const userId = await seedUser();
    const response = await readAllAs(userId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ updatedCount: 0 });
  });
});

describe('deleteExpiredNotifications', () => {
  const NOW = new Date('2026-12-01T18:23:00Z');
  const DAY = 24 * 60 * 60 * 1000;
  const boundary = NOW.getTime() - 90 * DAY;

  it('90日より厳密に古い通知だけを、既読・未読と宛先によらず削除する', async () => {
    const userId = await seedUser();
    const other = await seedUser();
    const db = createDb(env.DB);
    await insertNotification(userId, 1, { createdAt: new Date(boundary - 1000) });
    await insertNotification(userId, 2, { createdAt: new Date(boundary) });
    await insertNotification(userId, 3, { createdAt: new Date(boundary + 1000) });
    await insertNotification(userId, 4, {
      createdAt: new Date(boundary - 1000),
      readAt: new Date(boundary),
    });
    await insertNotification(other, 5, { createdAt: new Date(boundary - 1000) });
    await insertNotification(other, 6, { createdAt: new Date(boundary - 5 * DAY), readAt: NOW });
    await insertNotification(other, 7, { createdAt: new Date(boundary + 1000) });

    const deleted = await deleteExpiredNotifications(db, NOW);

    expect(deleted).toBe(4);
    expect((await selectNotifications()).map((row) => row.id).sort()).toEqual(
      [2, 3, 7].map(notificationId),
    );
  });

  it('同じ予定時刻で再実行しても結果は変わらず、0件を返す', async () => {
    const userId = await seedUser();
    await insertNotification(userId, 1, { createdAt: new Date(boundary - 1000) });
    const db = createDb(env.DB);

    expect(await deleteExpiredNotifications(db, NOW)).toBe(1);
    expect(await deleteExpiredNotifications(db, NOW)).toBe(0);
  });

  it('削除後は同じ eventKey の通知を保存し直せる', async () => {
    const userId = await seedUser();
    await insertNotification(userId, 1, { createdAt: new Date(boundary - 1000) });
    await deleteExpiredNotifications(createDb(env.DB), NOW);

    await save(notificationFor(userId, { eventKey: 'event-1' }));

    expect(await selectNotifications()).toHaveLength(1);
  });
});

describe('置き換えと保存条件', () => {
  const replacing = (
    userId: string,
    eventKey: string,
    overrides: Partial<NotificationInput> = {},
  ) => notificationFor(userId, { eventKey, replaceKey: 'topic', ...overrides });

  const keysOf = async () =>
    (await selectNotifications()).map((row) => `${row.userId}:${row.eventKey}`).sort();

  it('AC-3: 別イベントの通知は同じユーザー・同じ置き換えキーの旧通知を置き換える', async () => {
    const userId = await seedUser();
    const other = await seedUser();
    await save(
      replacing(userId, 'old'),
      replacing(other, 'old'),
      replacing(userId, 'other-key', { replaceKey: 'another' }),
    );

    await save(replacing(userId, 'new', { title: '新しい件名' }));

    expect(await keysOf()).toEqual([`${userId}:new`, `${userId}:other-key`, `${other}:old`].sort());
    expect((await selectNotifications()).find((row) => row.eventKey === 'new')).toMatchObject({
      title: '新しい件名',
      replaceKey: 'topic',
      type: 'shift-publication',
    });
  });

  it('AC-3: 同じイベントの再保存は保存済みの通知を変えない', async () => {
    const userId = await seedUser();
    await save(replacing(userId, 'old'));
    await save(replacing(userId, 'new'));
    const saved = await selectNotifications();

    await save(replacing(userId, 'new', { title: '別の件名' }));

    expect(await selectNotifications()).toEqual(saved);
  });

  it('AC-3: 新イベントが保存済みなら、旧イベントの置き換え削除も行わない', async () => {
    const userId = await seedUser();
    await save(replacing(userId, 'old'), notificationFor(userId, { eventKey: 'new' }));

    await save(replacing(userId, 'new'));

    expect(await keysOf()).toEqual([`${userId}:new`, `${userId}:old`].sort());
  });

  it('AC-3: 指定した宛先の置き換えキーの通知だけを明示削除し、空の宛先は空配列を返す', async () => {
    const db = createDb(env.DB);
    const a = await seedUser();
    const b = await seedUser();
    const c = await seedUser();
    await save(
      replacing(a, 'e'),
      replacing(b, 'e'),
      replacing(c, 'e'),
      replacing(a, 'x', { replaceKey: 'z' }),
    );

    await runBatch(buildNotificationDeletes(db, [a, b], 'topic'));

    expect(await keysOf()).toEqual([`${a}:x`, `${c}:e`].sort());
    expect(buildNotificationDeletes(db, [], 'topic')).toEqual([]);
  });

  it('AC-3: 宛先は90件ずつに分けて削除し、実 D1 の変数上限内で実行できる', async () => {
    const db = createDb(env.DB);
    const ids = Array.from({ length: 181 }, (_, i) => `user-${i}`);

    expect(buildNotificationDeletes(db, ids, 'topic')).toHaveLength(3);
    await runBatch(buildNotificationDeletes(db, ids, 'topic'));
  });

  it('AC-4: 保存条件が偽なら新規保存も旧通知の削除も行わない', async () => {
    const db = createDb(env.DB);
    const userId = await seedUser();
    await save(replacing(userId, 'old'));
    const saved = await selectNotifications();
    const requestExists = exists(
      db
        .select({ one: sql`1` })
        .from(availabilityRequests)
        .where(eq(availabilityRequests.id, 'missing')),
    );

    await runBatch(
      buildNotificationStatements(db, [replacing(userId, 'new')], {
        condition: requestExists,
      }).flat(),
    );

    expect(await selectNotifications()).toEqual(saved);
  });

  it('AC-4: 保存条件が真なら置き換えて保存し、種類・置き換えキー・期限を保存する', async () => {
    const db = createDb(env.DB);
    const userId = await seedUser();
    await save(replacing(userId, 'old'));

    await runBatch(
      buildNotificationStatements(
        db,
        [replacing(userId, 'new', { expiresAt: new Date('2030-01-01T00:00:00Z') })],
        { condition: sql`1 = 1` },
      ).flat(),
    );

    expect(await selectNotifications()).toMatchObject([
      {
        eventKey: 'new',
        type: 'shift-publication',
        replaceKey: 'topic',
        expiresAt: new Date('2030-01-01T00:00:00Z'),
        readAt: null,
      },
    ]);
  });

  it.each([
    ['業務条件なし', undefined],
    ['業務条件が真', sql`1 = 1`],
  ])(
    'AC-4: より新しいイベントが保存済みのユーザーは削除も保存も行わない（%s）',
    async (_name, condition) => {
      const db = createDb(env.DB);
      const withNewer = await seedUser();
      const withoutNewer = await seedUser();
      await save(replacing(withNewer, 'old'), replacing(withoutNewer, 'old'));
      await insertNotification(withNewer, 1, { eventKey: 'newer', replaceKey: 'topic' });

      await runBatch(
        buildNotificationStatements(
          db,
          [replacing(withNewer, 'mid'), replacing(withoutNewer, 'mid')],
          { condition, supersededByEventKey: 'newer' },
        ).flat(),
      );

      // 新しいイベントがある宛先は何も変わらず、ない宛先は通常どおり置き換わる
      expect(await keysOf()).toEqual(
        [`${withNewer}:old`, `${withNewer}:newer`, `${withoutNewer}:mid`].sort(),
      );
    },
  );

  it('AC-4: より新しいイベントの指定は、業務条件が偽なら従来どおり何も変えない', async () => {
    const db = createDb(env.DB);
    const userId = await seedUser();
    await save(replacing(userId, 'old'));

    await runBatch(
      buildNotificationStatements(db, [replacing(userId, 'mid')], {
        condition: sql`1 = 0`,
        supersededByEventKey: 'newer',
      }).flat(),
    );

    expect(await keysOf()).toEqual([`${userId}:old`]);
  });

  it('AC-4: batch が失敗すると、置き換えの削除も業務更新もロールバックする', async () => {
    const db = createDb(env.DB);
    const userId = await seedUser();
    await save(replacing(userId, 'old'));
    await env.DB.prepare(
      `CREATE TRIGGER test_fail_replace BEFORE INSERT ON notifications
       WHEN NEW.event_key = 'new'
       BEGIN SELECT RAISE(ABORT, 'test_replace_failure'); END`,
    ).run();
    try {
      await expect(
        runBatch([
          db.insert(shiftTypes).values({ name: '業務更新' }),
          ...buildNotificationStatements(db, [replacing(userId, 'new')]).flat(),
        ]),
      ).rejects.toThrow('test_replace_failure');
    } finally {
      await env.DB.prepare('DROP TRIGGER test_fail_replace').run();
    }

    expect((await selectNotifications()).map((row) => row.eventKey)).toEqual(['old']);
    expect(await selectShiftTypeNames()).toEqual([]);
  });

  it('新規保存できない種類（legacy）と空白の置き換えキーは保存前に例外にする', () => {
    const db = createDb(env.DB);

    expect(
      notificationInputSchema.safeParse({ ...notificationFor('u'), type: 'legacy' }).success,
    ).toBe(false);
    expect(() =>
      buildNotificationStatements(db, [notificationFor('u', { replaceKey: ' ' })]),
    ).toThrow(z.ZodError);
  });
});

describe('通知の期限', () => {
  const NOW = new Date('2026-12-01T00:00:00Z');
  const nowSeconds = NOW.getTime() / 1000;
  const at = (offset: number) => new Date((nowSeconds + offset) * 1000);

  beforeEach(() => {
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 期限なし・1秒前・ちょうど・1秒後の通知を入れる（連番 1〜4）。 */
  async function seedExpiries(userId: string) {
    await insertNotification(userId, 1, { expiresAt: null });
    await insertNotification(userId, 2, { expiresAt: at(-1) });
    await insertNotification(userId, 3, { expiresAt: at(0) });
    await insertNotification(userId, 4, { expiresAt: at(1) });
  }

  it('AC-5: 一覧と未読数は期限なしと期限が基準秒より後の通知だけを対象にする', async () => {
    const userId = await seedUser();
    await seedExpiries(userId);

    const page = await listAs(userId);

    expect(page.ids).toEqual([4, 1].map(notificationId));
    expect(page.unreadCount).toBe(2);
  });

  it('AC-5: 期限切れの通知は個別既読で 404、一括既読の対象外になる', async () => {
    const userId = await seedUser();
    await seedExpiries(userId);

    expect((await markReadAs(userId, notificationId(3))).status).toBe(404);
    expect((await markReadAs(userId, notificationId(2))).status).toBe(404);
    const readAll = await requestAs(userId, '/api/notifications/me/read-all', 'PUT');

    expect(await readAll.json()).toEqual({ updatedCount: 2 });
    const unread = (await selectNotifications()).filter((row) => row.readAt === null);
    expect(unread.map((row) => row.id).sort()).toEqual([2, 3].map(notificationId));
  });

  it('AC-5: 保持ジョブは期限が予定時刻以下の通知を、作成日時によらず削除する', async () => {
    const userId = await seedUser();
    await seedExpiries(userId);

    const deleted = await deleteExpiredNotifications(createDb(env.DB), NOW);

    expect(deleted).toBe(2);
    expect((await selectNotifications()).map((row) => row.id).sort()).toEqual(
      [1, 4].map(notificationId),
    );
  });
});
