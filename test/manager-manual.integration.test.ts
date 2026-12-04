import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import app from '../src/index';
import { createDb } from '../src/server/db/client';
import { users } from '../src/server/db/schema';
import type { Env } from '../src/server/types';
import { authHeader, seedUserToken } from './fixtures/auth';

/**
 * マネージャー向け利用ガイドの配信の統合テスト。
 * 本物の静的アセットはここに無いため、テスト用の ASSETS を差し込み、
 * Worker が MANAGER 以上にだけ取得・返却すること（取得の可否は ASSETS 呼び出しで確認する）を検証する。
 */

const PAGE = '/manual/manager/';
const IMAGE = '/manual/manager/images/users/user-edit.png';
const PAGE_HTML = '<!doctype html><title>マネージャー向け</title>';
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
/** 保護対象の応答に付けるキャッシュ制御 */
const NO_STORE = 'private, no-store';

/** 本物の ASSETS と同様に、存在する資産だけ返し、それ以外は SPA の index.html（200）を返す */
const assetsFetch = vi.fn(async (input: string | { url: string }) => {
  const { pathname } = new URL(typeof input === 'string' ? input : input.url);
  if (pathname === PAGE) {
    return new Response(PAGE_HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  if (pathname === IMAGE) {
    return new Response(IMAGE_BYTES, { headers: { 'content-type': 'image/png' } });
  }
  return new Response('<!doctype html><title>SPA</title>', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
});

afterEach(() => {
  vi.useRealTimers();
  assetsFetch.mockClear();
});

/** テスト用の ASSETS を持つ環境で要求する */
function get(path: string, init?: RequestInit) {
  const testEnv: Env = { ...(env as unknown as Env), ASSETS: { fetch: assetsFetch } as never };
  return app.request(path, init, testEnv);
}

describe('マネージャー向け利用ガイドの認可', () => {
  it.each([PAGE, IMAGE])('未ログインでは %s を 404 にし、アセットを取得しない', async (path) => {
    const res = await get(path);

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
    expect(await res.text()).toBe('Not Found');
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it.each([PAGE, IMAGE, '/manual/manager'])('無効な JWT では %s を 404 にする', async (path) => {
    const res = await get(path, authHeader('invalid.jwt.token'));

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it.each([PAGE, IMAGE])('MEMBER には %s を 404 にし、アセットを取得しない', async (path) => {
    const { token } = await seedUserToken({ role: 'MEMBER' });
    const res = await get(path, authHeader(token));

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it('無効化された MANAGER も 404 にする', async () => {
    const { token } = await seedUserToken({ role: 'MANAGER', isActive: false });
    const res = await get(PAGE, authHeader(token));

    expect(res.status).toBe(404);
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it.each(['MANAGER', 'ADMIN'] as const)('%s は本文を取得できる', async (role) => {
    const { token } = await seedUserToken({ role });
    const res = await get(PAGE, authHeader(token));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PAGE_HTML);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
  });

  it.each(['MANAGER', 'ADMIN'] as const)('%s は画像を取得できる', async (role) => {
    const { token } = await seedUserToken({ role });
    const res = await get(IMAGE, authHeader(token));

    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(IMAGE_BYTES);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
  });

  it('アセットは条件付き要求のヘッダーを引き継がず、常に全体を取得する', async () => {
    const { token } = await seedUserToken({ role: 'MANAGER' });
    await get(PAGE, {
      headers: {
        cookie: `auth-token=${token}`,
        'if-none-match': '"x"',
        'sec-fetch-mode': 'navigate',
      },
    });

    expect(assetsFetch).toHaveBeenCalledTimes(1);
    expect(assetsFetch).toHaveBeenCalledWith(`http://localhost${PAGE}`);
  });

  it('末尾スラッシュなしは、MANAGER だけを正規の URL へ案内する', async () => {
    const { token } = await seedUserToken({ role: 'MANAGER' });
    const res = await get('/manual/manager', authHeader(token));

    expect(res.status).toBe(308);
    expect(new URL(res.headers.get('location') ?? '', 'http://localhost').pathname).toBe(PAGE);
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
    const anonymous = await get('/manual/manager');
    expect(anonymous.status).toBe(404);
    expect(anonymous.headers.get('location')).toBeNull();
  });

  it.each([
    '/manual/manager/index.html',
    '/manual/manager/missing.html',
    '/manual/manager/images/users/user-edit.png/',
    '/manual/manager/images/users/missing.png',
    '/manual/manager/images/users',
    '/manual/manager/images/../index.html',
    '/manual/manager/images/users/%2e%2e/user-edit.png',
    '/manual/manager/images/users/user-edit%2Epng',
    '/manual/manager/images/users%2Fuser-edit.png',
    '/manual/manager//images/users/user-edit.png',
    '/manual/manager/images//users/user-edit.png',
    '/manual/manager/images/users/.hidden/x.png',
  ])('MANAGER でも許可リスト外の %s は 404 にし、SPA のページを返さない', async (path) => {
    const { token } = await seedUserToken({ role: 'MANAGER' });
    const res = await get(path, authHeader(token));

    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not Found');
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
  });

  it('画像の位置で SPA フォールバックの HTML が返っても、画像として返さない', async () => {
    const { token } = await seedUserToken({ role: 'MANAGER' });
    // ビルドに無い画像: テスト用 ASSETS は SPA の HTML（200）を返す
    const res = await get('/manual/manager/images/users/not-built.png', authHeader(token));

    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not Found');
  });

  it('アセットが無い場合は 404 にする', async () => {
    const { token } = await seedUserToken({ role: 'MANAGER' });
    assetsFetch.mockResolvedValueOnce(new Response('missing', { status: 404 }));
    const res = await get(IMAGE, authHeader(token));

    expect(res.status).toBe(404);
  });

  it('GET 以外は配信しない', async () => {
    const { token } = await seedUserToken({ role: 'MANAGER' });
    const res = await get(PAGE, {
      method: 'POST',
      headers: { cookie: `auth-token=${token}`, 'sec-fetch-site': 'same-origin' },
    });

    expect(res.status).toBe(404);
    expect(assetsFetch).not.toHaveBeenCalled();
  });

  it('JWT の更新間隔を過ぎたら、成功応答でも Cookie を更新して no-store を維持する', async () => {
    const { token, userId } = await seedUserToken({ role: 'MANAGER' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 16 * 60 * 1000);

    const res = await get(PAGE, authHeader(token));

    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('auth-token=');
    expect(res.headers.get('cache-control')).toBe(NO_STORE);
    expect(await res.text()).toBe(PAGE_HTML);
    // 更新時の DB のロールを使う: MEMBER に降格済みなら、同じ要求から取得できない
    await createDb(env.DB).update(users).set({ role: 'MEMBER' }).where(eq(users.id, userId));
    const demoted = await get(PAGE, authHeader(token));
    expect(demoted.status).toBe(404);
    expect(demoted.headers.get('cache-control')).toBe(NO_STORE);
    expect(demoted.headers.get('set-cookie')).toContain('auth-token=');
  });
});
