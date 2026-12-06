import { QueryClient } from '@tanstack/react-query';
import { isRedirect } from '@tanstack/react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { requireAuthenticated, requireMinimumRole } from '../src/features/auth/auth-guard';
import type { MeResponse, Role } from '../src/features/auth/schema';

/**
 * ルートガード（requireAuthenticated / requireMinimumRole）のユニットテスト。
 * ルート定義を介さず、構造型の引数でガードを直接呼び出して redirect の内容を検証する。
 */

function meOf(role: Role): MeResponse {
  return {
    id: 'user',
    displayName: 'テスト太郎',
    pictureUrl: null,
    role,
    instructorId: null,
    isActive: true,
  };
}

/** 本人確認の fetch をスタブし、ガードに渡す引数を作る */
function setup(response: Response, location = { pathname: '/shift-types', searchStr: '' }) {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { args: { context: { queryClient }, location }, queryClient };
}

/** ガードが投げた redirect の options を返す。投げられなければ undefined、redirect 以外の例外は再送出する */
async function redirectOf(guard: Promise<unknown>) {
  try {
    await guard;
  } catch (error) {
    if (isRedirect(error)) return error.options;
    throw error;
  }
  return undefined;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requireAuthenticated', () => {
  it.each([401, 403])(
    'HTTP %s は未認証として、パスと検索文字列付きでログインへ遷移させる',
    async (status) => {
      const { args, queryClient } = setup(new Response(null, { status }), {
        pathname: '/shift-types',
        searchStr: '?tab=a&q=%E3%82%B9%E3%82%AD%E3%83%BC',
      });

      const options = await redirectOf(requireAuthenticated(args));

      expect(options).toMatchObject({
        to: '/login',
        search: { redirect: '/shift-types?tab=a&q=%E3%82%B9%E3%82%AD%E3%83%BC' },
      });
      expect(options).not.toHaveProperty('replace');
      queryClient.clear();
    },
  );

  it('検索文字列がなければパスだけを戻り先にする', async () => {
    const { args, queryClient } = setup(new Response(null, { status: 401 }), {
      pathname: '/weather-point',
      searchStr: '',
    });

    expect(await redirectOf(requireAuthenticated(args))).toMatchObject({
      search: { redirect: '/weather-point' },
    });
    queryClient.clear();
  });

  it('認証済みなら User を返す', async () => {
    const { args, queryClient } = setup(Response.json(meOf('MEMBER')));

    await expect(requireAuthenticated(args)).resolves.toEqual(meOf('MEMBER'));
    queryClient.clear();
  });

  it('グローバルの staleTime に関係なく、呼び出しごとに本人確認を再検証する', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(meOf('ADMIN')))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
    const args = { context: { queryClient }, location: { pathname: '/', searchStr: '' } };

    await expect(requireAuthenticated(args)).resolves.toMatchObject({ role: 'ADMIN' });
    expect(await redirectOf(requireAuthenticated(args))).toMatchObject({ to: '/login' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    queryClient.clear();
  });

  it.each([500, 503, 404])('HTTP %s は未認証扱いにせず、実エラーとして伝播する', async (status) => {
    const { args, queryClient } = setup(new Response(null, { status }));

    const error = await requireAuthenticated(args).catch((e: unknown) => e);

    expect(isRedirect(error)).toBe(false);
    expect(error).toMatchObject({ status, message: 'ユーザー情報の取得に失敗しました' });
    queryClient.clear();
  });

  it('通信エラーはそのまま伝播する', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network')));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const error = await requireAuthenticated({
      context: { queryClient },
      location: { pathname: '/', searchStr: '' },
    }).catch((e: unknown) => e);

    expect(isRedirect(error)).toBe(false);
    expect(error).toBeInstanceOf(TypeError);
    queryClient.clear();
  });

  it('レスポンス検証エラーは redirect にせず伝播する', async () => {
    const { args, queryClient } = setup(Response.json({ id: 'user', role: 'OWNER' }));

    const error = await requireAuthenticated(args).catch((e: unknown) => e);

    expect(isRedirect(error)).toBe(false);
    expect(error).toBeInstanceOf(Error);
    queryClient.clear();
  });
});

describe('requireMinimumRole', () => {
  const cases: Array<[Role, Role, boolean]> = [
    ['MEMBER', 'MANAGER', false],
    ['MANAGER', 'MANAGER', true],
    ['ADMIN', 'MANAGER', true],
    ['MEMBER', 'ADMIN', false],
    ['MANAGER', 'ADMIN', false],
    ['ADMIN', 'ADMIN', true],
  ];

  it.each(cases)(
    '%s が最低ロール %s を要求されると、通過は %s',
    async (role, required, allowed) => {
      const { args, queryClient } = setup(Response.json(meOf(role)));

      if (allowed) {
        await expect(requireMinimumRole(args, required)).resolves.toEqual(meOf(role));
      } else {
        expect(await redirectOf(requireMinimumRole(args, required))).toMatchObject({ to: '/' });
      }
      queryClient.clear();
    },
  );

  it('未認証ならロール判定の前に戻り先付きでログインへ遷移させる', async () => {
    const { args, queryClient } = setup(new Response(null, { status: 401 }), {
      pathname: '/weather-point',
      searchStr: '?a=1',
    });

    expect(await redirectOf(requireMinimumRole(args, 'ADMIN'))).toMatchObject({
      to: '/login',
      search: { redirect: '/weather-point?a=1' },
    });
    queryClient.clear();
  });

  it('本人確認の実エラーは redirect にせず伝播する', async () => {
    const { args, queryClient } = setup(new Response(null, { status: 500 }));

    const error = await requireMinimumRole(args, 'ADMIN').catch((e: unknown) => e);

    expect(isRedirect(error)).toBe(false);
    expect(error).toMatchObject({ status: 500 });
    queryClient.clear();
  });
});
