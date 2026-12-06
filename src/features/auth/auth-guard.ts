import type { QueryClient } from '@tanstack/react-query';
import { redirect } from '@tanstack/react-router';

import { readAutoLoginAttempt, saveAutoLoginAttempt } from './auto-login-attempt';
import { getLineAutoLoginUrl, type LoginSearch } from './login-policy';
import { meQueryOptions } from './queries';
import { hasMinimumRole, type MeResponse, type Role } from './schema';

/**
 * 現在の認証状態を取得する（未認証なら null）。
 * TanStack Query のキャッシュを共有し、ルートガードとコンポーネント表示で同じ結果を使う。
 * 認証主体の取り違えを避けるため、グローバルの `staleTime` に関係なく毎回再検証する。
 */
export async function fetchMe(queryClient: QueryClient): Promise<MeResponse | null> {
  return await queryClient.fetchQuery(meQueryOptions());
}

/** ルートガードが受け取る構造型の引数。TanStack Router の `beforeLoad` 引数から必要な部分だけを取る */
export type RouteGuardArgs = {
  /** ルーターコンテキスト */
  context: { queryClient: QueryClient };
  /** 現在のルート位置（認証後の戻り先に使う） */
  location: { pathname: string; searchStr: string };
};

/**
 * 認証必須ルートのガード。未認証なら現在のパスと検索文字列を戻り先に付けてログインへ遷移させる。
 * 401・403 は未認証として扱い、通信エラー・5xx・レスポンス検証エラーはそのまま投げる。
 *
 * @param args - ルーターコンテキストと現在位置
 * @returns 認証済みの User
 * @throws 未認証時は `/login` への redirect
 */
export async function requireAuthenticated({
  context,
  location,
}: RouteGuardArgs): Promise<MeResponse> {
  const user = await fetchMe(context.queryClient);
  if (!user) {
    throw redirect({
      to: '/login',
      search: { redirect: location.pathname + location.searchStr },
    });
  }
  return user;
}

/**
 * 最低ロールを要求するルートのガード。未認証ならログインへ、ロール不足なら `/` へ遷移させる。
 *
 * @param args - ルーターコンテキストと現在位置
 * @param role - 要求する最低ロール
 * @returns 条件を満たした User
 * @throws 未認証時は `/login`、ロール不足時は `/` への redirect
 */
export async function requireMinimumRole(args: RouteGuardArgs, role: Role): Promise<MeResponse> {
  const user = await requireAuthenticated(args);
  if (!hasMinimumRole(user.role, role)) {
    throw redirect({ to: '/' });
  }
  return user;
}

/** ログインページ用。既に認証済みかどうかを返す（認証済みなら遷移先を弾く） */
export async function isAuthenticated(queryClient: QueryClient): Promise<boolean> {
  return (await fetchMe(queryClient)) !== null;
}

/** 認証済みなら戻り先へ、未認証の LINE 内ブラウザなら OAuth へ遷移する */
export async function guardLoginPage(
  queryClient: QueryClient,
  search: LoginSearch,
  userAgent: string,
): Promise<void> {
  if (await isAuthenticated(queryClient)) {
    throw redirect({ to: search.redirect ?? '/' });
  }
  const href = getLineAutoLoginUrl(userAgent, search);
  if (href) {
    const pending = readAutoLoginAttempt();
    if (pending || !saveAutoLoginAttempt(search)) {
      throw redirect({
        to: '/login',
        search: {
          redirect: search.redirect ?? pending?.redirect,
          invite: search.invite ?? pending?.invite,
          error: pending ? 'auto_login_failed' : 'auto_login_unavailable',
        },
        replace: true,
      });
    }
    throw redirect({ href, reloadDocument: true, replace: true });
  }
}
