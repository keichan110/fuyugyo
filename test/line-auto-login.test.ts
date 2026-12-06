import { QueryClient } from '@tanstack/react-query';
import { isRedirect } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchMe, guardLoginPage, requireAuthenticated } from '../src/features/auth/auth-guard';
import {
  getLineAutoLoginUrl,
  getLineLoginUrl,
  getLoginErrorMessage,
  type LoginSearch,
} from '../src/features/auth/login-policy';

const lineUserAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Line/15.0.0';

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * `/login?...` 形式のパスを LoginSearch に変換する。
 * 文字列の単純なクエリだけを想定した簡易変換で、ルーターの JSON 解釈や重複キーの扱いは再現しない。
 */
function toLoginSearch(path: string): LoginSearch {
  const params = new URL(path, 'http://localhost').searchParams;
  return {
    redirect: params.get('redirect') ?? undefined,
    invite: params.get('invite') ?? undefined,
    error: params.get('error') ?? undefined,
  };
}

/** ログインガードを直接実行する（本人確認の fetch は認証済み/401 をスタブする） */
async function runLoginGuard(userAgent: string, path: string, authenticated = false) {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(
      authenticated
        ? Response.json({
            id: 'user',
            displayName: 'テスト太郎',
            role: 'MEMBER',
            isActive: true,
            pictureUrl: null,
            instructorId: null,
          })
        : new Response(null, { status: 401 }),
    ),
  );
  const queryClient = new QueryClient();
  try {
    await guardLoginPage(queryClient, toLoginSearch(path), userAgent);
  } finally {
    queryClient.clear();
  }
}

/** ガードが投げた redirect の options を返す。redirect でない例外は再送出し、投げられなければ失敗させる */
async function catchRedirect(guard: Promise<unknown>) {
  try {
    await guard;
  } catch (error) {
    if (isRedirect(error)) return error.options;
    throw error;
  }
  throw new Error('redirect が投げられるはず');
}

/** redirect options の search から戻り先を取り出す */
function redirectParam(options: { search?: unknown }): string {
  const { search } = options;
  if (typeof search === 'object' && search !== null && 'redirect' in search) {
    if (typeof search.redirect === 'string') return search.redirect;
  }
  throw new Error('search.redirect が必要');
}

describe('ログインルートの認証ガード', () => {
  it('保護ページから OAuth まで元のパスとクエリを保持する', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 })),
    );
    const queryClient = new QueryClient();
    const guard = await catchRedirect(
      requireAuthenticated({
        context: { queryClient },
        location: { pathname: '/shifts', searchStr: '?date=2026-01' },
      }),
    );
    expect(guard.to).toBe('/login');
    const params = new URLSearchParams({ redirect: redirectParam(guard) });
    const options = await catchRedirect(runLoginGuard(lineUserAgent, `/login?${params}`));
    expect(options.href).toBe('/api/auth/line/login?redirect=%2Fshifts%3Fdate%3D2026-01');
    queryClient.clear();
  });
  it('LINE 内の未認証ユーザーはログイン画面を描画せず OAuth へリダイレクトする', async () => {
    const options = await catchRedirect(
      runLoginGuard(lineUserAgent, '/login?redirect=%2Fshifts&invite=token'),
    );
    expect(options).toMatchObject({
      href: '/api/auth/line/login?redirect=%2Fshifts&invite=token',
      reloadDocument: true,
      replace: true,
    });
  });

  it.each([
    [lineUserAgent, '/login?error=auth_failed'],
    ['Mozilla/5.0 Chrome/130.0', '/login?redirect=%2Fshifts'],
  ])('エラー表示時と外部ブラウザはログイン画面に留まる', async (userAgent, path) => {
    await expect(runLoginGuard(userAgent, path)).resolves.toBeUndefined();
  });

  it('認証済みなら LINE 内でも OAuth を開始せず元のパスへ戻る', async () => {
    const options = await catchRedirect(
      runLoginGuard(lineUserAgent, '/login?redirect=%2Fshifts', true),
    );
    expect(options).toMatchObject({ to: '/shifts' });
    expect(options.reloadDocument).not.toBe(true);
  });

  it('OAuth 後も認証できなければ再び自動ログインせず、招待と戻り先を保持して手動再試行へ切り替える', async () => {
    const initial = await catchRedirect(
      runLoginGuard(lineUserAgent, '/login?redirect=%2Fshifts%3Fdate%3D2026-01&invite=token'),
    );
    expect(initial.reloadDocument).toBe(true);

    const returned = await catchRedirect(
      runLoginGuard(lineUserAgent, '/login?redirect=%2Fshifts%3Fdate%3D2026-01'),
    );
    expect(returned).toMatchObject({
      to: '/login',
      search: { redirect: '/shifts?date=2026-01', invite: 'token', error: 'auto_login_failed' },
      replace: true,
    });
    expect(returned.reloadDocument).not.toBe(true);
    await expect(
      runLoginGuard(
        lineUserAgent,
        '/login?error=auto_login_failed&invite=token&redirect=%2Fshifts',
      ),
    ).resolves.toBeUndefined();
    expect(getLineLoginUrl({ invite: 'token', redirect: '/shifts?date=2026-01' })).toBe(
      '/api/auth/line/login?redirect=%2Fshifts%3Fdate%3D2026-01&invite=token',
    );
  });

  it('保護ページで本人確認が成功したら、次のセッション切れでは再び自動ログインできる', async () => {
    await catchRedirect(runLoginGuard(lineUserAgent, '/login'));
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          id: 'user',
          displayName: 'テスト太郎',
          role: 'MEMBER',
          isActive: true,
          pictureUrl: null,
          instructorId: null,
        }),
      ),
    );
    const queryClient = new QueryClient();
    expect(await fetchMe(queryClient)).not.toBeNull();
    queryClient.clear();

    const options = await catchRedirect(runLoginGuard(lineUserAgent, '/login'));
    expect(options.href).toBe('/api/auth/line/login?redirect=%2F');
  });

  it('タブ内ストレージがない環境では自動遷移せず手動ログインへ切り替える', async () => {
    vi.stubGlobal('sessionStorage', undefined);
    const options = await catchRedirect(runLoginGuard(lineUserAgent, '/login?invite=token'));
    expect(options).toMatchObject({
      to: '/login',
      search: { invite: 'token', error: 'auto_login_unavailable' },
    });
    expect(options.reloadDocument).not.toBe(true);
  });

  it('ストレージへの書き込みが拒否された場合も自動遷移しない', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('保存不可');
      },
      removeItem: () => undefined,
    });
    const options = await catchRedirect(runLoginGuard(lineUserAgent, '/login'));
    expect(options).toMatchObject({
      to: '/login',
      search: { error: 'auto_login_unavailable' },
    });
  });

  it('保存内容が破損していても自動ログインを繰り返さず、手動ログインは利用できる', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => 'invalid-json',
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    const options = await catchRedirect(runLoginGuard(lineUserAgent, '/login?invite=token'));
    expect(options).toMatchObject({
      to: '/login',
      search: { invite: 'token', error: 'auto_login_failed' },
    });
    await expect(
      runLoginGuard(lineUserAgent, '/login?error=auto_login_failed&invite=token'),
    ).resolves.toBeUndefined();
  });

  it('ストレージの削除が拒否されても本人確認は成功する', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => '{}',
      setItem: () => undefined,
      removeItem: () => {
        throw new Error('削除不可');
      },
    });
    const options = await catchRedirect(
      runLoginGuard(lineUserAgent, '/login?redirect=%2Fshifts', true),
    );
    expect(options).toMatchObject({ to: '/shifts' });
  });

  it('認証が確認できない間に別の招待を開いた場合は、新しい招待を優先して手動再試行できる', async () => {
    await catchRedirect(runLoginGuard(lineUserAgent, '/login?invite=old-token'));
    const options = await catchRedirect(runLoginGuard(lineUserAgent, '/login?invite=new-token'));
    expect(options).toMatchObject({
      to: '/login',
      search: { invite: 'new-token', error: 'auto_login_failed' },
    });
  });
});

describe('ログイン失敗時の案内', () => {
  it.each([
    [
      'invitation_required',
      'このLINEアカウントは登録されていません。登録済みの方は、登録したLINEアカウントでログインし直してください。初めての方は、管理者から届いた招待リンクを開いてください。',
    ],
    [
      'invitation_invalid',
      'この招待リンクは利用できません。管理者に招待リンクの再発行を依頼してください。',
    ],
    ['inactive_user', 'このアカウントは現在利用停止中です。管理者にお問い合わせください。'],
  ])('再試行では解消しないエラー（%s）は原因と次の行動を案内する', (error, message) => {
    expect(getLoginErrorMessage(error)).toBe(message);
  });

  it.each([
    'auth_failed',
    'token_exchange_failed',
    'profile_fetch_failed',
    'user_creation_failed',
    'unknown_error',
    '',
  ])('その他のエラー（%s）は従来どおり再試行を案内する', (error) => {
    expect(getLoginErrorMessage(error)).toBe('ログインに失敗しました。もう一度お試しください。');
  });

  it('自動ログインを開始できなければボタンからのログインを案内する', () => {
    expect(getLoginErrorMessage('auto_login_unavailable')).toBe(
      '自動ログインを開始できませんでした。下のボタンからログインしてください。',
    );
  });

  it('自動ログイン後の認証確認失敗ではCookie設定と手動再試行を案内する', () => {
    expect(getLoginErrorMessage('auto_login_failed')).toContain('Cookie設定');
  });

  it('Rate Limit 超過時は時間をおいて再試行するよう案内する', () => {
    expect(getLoginErrorMessage('rate_limited')).toContain('1分ほど待ってから');
  });

  it.each(['session_expired', 'invalid_session', 'invalid_state'])(
    'セッションを復元できない場合（%s）は招待リンクの開き直しを案内する',
    (error) => {
      expect(getLoginErrorMessage(error)).toContain('招待リンクを開き直してください');
    },
  );
});

describe('LINE 内ブラウザの自動ログイン', () => {
  it('LINE 内ブラウザと LIFF は元のパスとクエリを保持して OAuth へ進む', () => {
    expect(getLineAutoLoginUrl(lineUserAgent, { redirect: '/shifts?date=2026-01' })).toBe(
      '/api/auth/line/login?redirect=%2Fshifts%3Fdate%3D2026-01',
    );
  });

  it('招待トークンを OAuth 開始 URL に保持する', () => {
    expect(
      getLineAutoLoginUrl(lineUserAgent, { invite: 'invite-token', redirect: '/shifts' }),
    ).toBe('/api/auth/line/login?redirect=%2Fshifts&invite=invite-token');
  });

  it('戻り先の指定がなければホームへ戻る', () => {
    expect(getLineAutoLoginUrl(lineUserAgent, {})).toBe('/api/auth/line/login?redirect=%2F');
  });

  it.each(['auth_failed', 'inactive_user', 'invitation_invalid', 'rate_limited', ''])(
    'エラー（%s）があれば自動ログインを止める',
    (error) => {
      expect(getLineAutoLoginUrl(lineUserAgent, { error, invite: 'invite-token' })).toBeNull();
    },
  );

  it.each([
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1',
    '',
  ])('PC・外部ブラウザ（%s）は自動ログインしない', (userAgent) => {
    expect(getLineAutoLoginUrl(userAgent, { invite: 'invite-token' })).toBeNull();
  });

  it('手動で再試行する場合も招待と戻り先を引き継ぐ', () => {
    expect(getLineLoginUrl({ invite: 'token+with/slash', redirect: '/shifts?date=2026-01' })).toBe(
      '/api/auth/line/login?redirect=%2Fshifts%3Fdate%3D2026-01&invite=token%2Bwith%2Fslash',
    );
  });
});
