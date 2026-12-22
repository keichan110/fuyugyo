import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { signPostingToken, verifyPostingToken } from '../src/features/postings/link-token';
import { renderPostingPdf, selectPostingPdfRenderer } from '../src/features/postings/posting-pdf';
import app from '../src/index';
import { parseDate } from '../src/lib/date';
import { createDb } from '../src/server/db/client';
import {
  departmentShiftTypes,
  instructors,
  shiftAssignments,
  shifts,
  shiftTypes,
} from '../src/server/db/schema';
import { workerSentryOptions } from '../src/server/sentry';
import type { Env } from '../src/server/types';
import { seedToken } from './fixtures/auth';

/** 公開リンクの発行と閲覧の統合テスト（実 D1・実 R2） */

const { captureException } = vi.hoisted(() => {
  vi.resetModules();
  return { captureException: vi.fn() };
});

vi.mock('@sentry/cloudflare', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/cloudflare')>()),
  captureException,
}));

const SECRET = 'test-postings-link-secret';
/** 作成日（JST の 2026-12-22） */
const NOW = Date.parse('2026-12-22T10:00:00+09:00');
const WEEK = 7 * 24 * 60 * 60 * 1000;
const NOT_FOUND_TEXT = 'リンクの有効期限が切れています。依頼した人にもう一度送ってもらってください';
const RETRY_TEXT = '時間をおいて再度お試しください';

const testEnv = (overrides: Partial<Env> = {}): Env => ({
  ...env,
  APP_URL: 'https://app.example.com',
  POSTINGS_LINK_SECRET: SECRET,
  POSTINGS_PDF_FIXTURE: '1',
  ...overrides,
});

/** 触れると失敗する D1。公開ルートが DB を使わないことの確認に使う */
const unusableDb = () =>
  new Proxy(env.DB, {
    get() {
      throw new Error('D1 に触れた');
    },
  });

async function issue(departmentCode: string, bindings: Env = testEnv()) {
  const token = await seedToken({ role: 'MEMBER' });
  return app.request(
    'http://localhost/api/postings/links',
    {
      method: 'POST',
      headers: {
        cookie: `auth-token=${token}`,
        'Content-Type': 'application/json',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ departmentCode }),
    },
    bindings,
  );
}

async function issuedPath(): Promise<string> {
  const res = await issue('ski');
  const { url } = await res.json<{ url: string }>();
  return new URL(url).pathname;
}

/** 本体のアプリ経由で、DB を使えない状態にして公開リンクを開く。 */
const open = (path: string, overrides: Partial<Env> = {}) =>
  app.request(path, {}, testEnv({ DB: unusableDb(), ...overrides }));

async function expectPublicHeaders(res: Response): Promise<void> {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-robots-tag')).toBe('noindex');
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const db = createDb(env.DB);
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db
    .insert(shiftTypes)
    .values({ id: 'general', name: '一般', isActive: true })
    .onConflictDoNothing();
  await db
    .insert(departmentShiftTypes)
    .values({ departmentCode: 'ski', shiftTypeId: 'general', sortOrder: 1 })
    .onConflictDoNothing();
  await db
    .insert(instructors)
    .values({ id: 'i1', lastName: '佐藤', firstName: '健一', status: 'ACTIVE' })
    .onConflictDoNothing();
  await db.insert(shifts).values([
    {
      id: 'published',
      date: parseDate('2026-12-23'),
      departmentCode: 'ski',
      shiftTypeId: 'general',
      status: 'PUBLISHED',
    },
    {
      id: 'draft',
      date: parseDate('2026-12-24'),
      departmentCode: 'snowboard',
      shiftTypeId: 'general',
      status: 'DRAFT',
    },
  ]);
  await db.insert(shiftAssignments).values([
    { shiftId: 'published', instructorId: 'i1' },
    { shiftId: 'draft', instructorId: 'i1' },
  ]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('POST /api/postings/links', () => {
  it('ログインした利用者に、APP_URL 基準の URL と7日後の期限を返す', async () => {
    const res = await issue('ski');

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json<{ url: string; expiresAt: string }>();
    const url = new URL(body.url);
    expect(url.origin).toBe('https://app.example.com');
    expect(url.pathname).toMatch(/^\/p\/[\w-]+\.[\w-]+$/);
    expect(url.searchParams.get('openExternalBrowser')).toBe('1');
    expect(Date.parse(body.expiresAt)).toBe(NOW + WEEK);
  });

  it('公開済みの割当がない部門は 404', async () => {
    const res = await issue('snowboard');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ message: 'この部門には印刷できるシフトがありません' });
  });

  it('不正な部門コードは 400、未認証は 401', async () => {
    expect((await issue('both')).status).toBe(400);
    const res = await app.request(
      'http://localhost/api/postings/links',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ departmentCode: 'ski' }),
      },
      testEnv(),
    );
    expect(res.status).toBe(401);
  });

  it('固定の PDF は、専用フラグがありループバック宛ての場合だけ使う', () => {
    const select = (flag: string | undefined, url: string) =>
      selectPostingPdfRenderer(flag ? { POSTINGS_PDF_FIXTURE: flag } : {}, url);

    expect(select('1', 'http://localhost:5180/x')).not.toBe(renderPostingPdf);
    expect(select('1', 'http://127.0.0.1:5180/x')).not.toBe(renderPostingPdf);
    expect(select('1', 'https://app.example.com/x')).toBe(renderPostingPdf);
    expect(select(undefined, 'http://localhost:5180/x')).toBe(renderPostingPdf);
  });
});

describe('GET /p/:token', () => {
  it('未ログインで inline の PDF を返し、D1 に触れない', async () => {
    const res = await open(await issuedPath());

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toContain('inline');
    expect(new TextDecoder().decode(await res.arrayBuffer()).startsWith('%PDF')).toBe(true);
    await expectPublicHeaders(res);
  });

  it('期限の直前は開け、期限と同時刻から 404', async () => {
    const path = await issuedPath();

    vi.setSystemTime(NOW + WEEK - 1);
    expect((await open(path)).status).toBe(200);
    vi.setSystemTime(NOW + WEEK);
    const res = await open(path);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain(NOT_FOUND_TEXT);
    await expectPublicHeaders(res);
  });

  it('改ざん・別の鍵・形式不正・余分なパスは同じ 404', async () => {
    const path = await issuedPath();
    const forged = await signPostingToken(
      { departmentCode: 'ski', key: 'postings/x.pdf', expiresAt: NOW + WEEK },
      'other-secret',
    );
    const [body = '', signature = ''] = path.slice('/p/'.length).split('.');
    const tampered = `${body.startsWith('A') ? 'B' : 'A'}${body.slice(1)}.${signature}`;

    for (const target of [
      `/p/${tampered}`,
      `/p/${forged}`,
      '/p/abc',
      '/p/a.b.c',
      '/p/a/b',
      '/p/',
    ]) {
      const res = await open(target);
      expect(res.status, target).toBe(404);
      expect(await res.text()).toContain(NOT_FOUND_TEXT);
      await expectPublicHeaders(res);
    }
    await expect(verifyPostingToken('!.!', SECRET, NOW)).resolves.toBeNull();
  });

  it('PDF がなくなっていれば 404', async () => {
    const token = await signPostingToken(
      { departmentCode: 'ski', key: 'postings/missing.pdf', expiresAt: NOW + WEEK },
      SECRET,
    );
    const res = await open(`/p/${token}`);

    expect(res.status).toBe(404);
    await expectPublicHeaders(res);
  });

  it('シークレット未設定と R2 の障害は、再試行を案内する 500', async () => {
    const path = await issuedPath();
    const brokenBucket = {
      ...env.POSTINGS_BUCKET,
      get: () => Promise.reject(new Error('R2 down')),
    };

    for (const overrides of [{ POSTINGS_LINK_SECRET: '' }, { POSTINGS_BUCKET: brokenBucket }]) {
      const res = await open(path, overrides);
      expect(res.status).toBe(500);
      expect(await res.text()).toContain(RETRY_TEXT);
      await expectPublicHeaders(res);
    }
  });

  it('障害の通知は固定の内容だけで、ログにもトークンを出さない', async () => {
    const path = await issuedPath();
    const token = path.slice('/p/'.length);
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    const brokenBucket = {
      ...env.POSTINGS_BUCKET,
      get: () => Promise.reject(new Error(`R2 down ${token}`)),
    };

    const res = await open(path, { POSTINGS_BUCKET: brokenBucket });

    expect(res.status).toBe(500);
    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new Error('Operation failed: postings.public (storage_error)'),
      { tags: { endpoint: 'postings.public', failureKind: 'storage_error' } },
    );
    expect(JSON.stringify(logs.flatMap((log) => log.mock.calls))).not.toContain(token);
  });

  it('処理名にパスを含むイベントは、処理名を除いて送る', () => {
    const beforeSend = workerSentryOptions(env).beforeSend;
    const event = beforeSend?.({ type: undefined, transaction: 'GET /p/secret-token' }, {});

    expect(event).not.toHaveProperty('transaction');
  });
});
