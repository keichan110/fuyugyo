import type { CookieOptions } from 'hono/utils/cookie';

/**
 * 認証で用いる Cookie 名と設定。
 * `auth-token` が JWT（ログインセッション本体）、`auth-session` が OAuth state の一時保管、
 * `line-friend-prompted` が友だち追加の再誘導を行った記録。
 */

/**
 * 本番環境かどうかを APP_URL から判定する（HTTPS なら本番扱い）。
 * Cookie の `secure` 属性を決めるため、認証 API と認証ミドルウェアで共有する。
 *
 * @param env - `APP_URL` を持つ環境変数
 */
export function isProductionEnv(env: { APP_URL: string }): boolean {
  return env.APP_URL.startsWith('https://');
}

/** JWT を載せる Cookie 名 */
export const AUTH_COOKIE = 'auth-token';
/** OAuth state を一時保管する Cookie 名 */
export const SESSION_COOKIE = 'auth-session';

/** 友だち追加の再誘導を行ったことを記録する Cookie 名 */
export const FRIEND_PROMPT_COOKIE = 'line-friend-prompted';
/** 友だち追加を断った人へ再度誘導するまでの間隔（秒）。1週間 */
export const FRIEND_PROMPT_MAX_AGE = 7 * 24 * 60 * 60;

/** OAuth state Cookie の有効期間（秒）。認証フロー完了までの短期間のみ */
export const SESSION_MAX_AGE = 10 * 60;

/**
 * JWT Cookie のオプションを返す。
 * `secure` は本番のみ（ローカル HTTP 開発を許容するため）。
 * `sameSite=Lax` は LINE からのトップレベルリダイレクトで Cookie を送るために必要。
 *
 * @param maxAge - 有効期間（秒）。JWT の有効期限と揃える
 * @param isProduction - 本番環境かどうか
 */
export function authCookieOptions(maxAge: number, isProduction: boolean): CookieOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'Lax',
    path: '/',
    maxAge,
  };
}

/**
 * OAuth state Cookie のオプションを返す。
 *
 * @param isProduction - 本番環境かどうか
 */
export function sessionCookieOptions(isProduction: boolean): CookieOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_MAX_AGE,
  };
}

/**
 * 友だち追加の再誘導 Cookie のオプションを返す。
 *
 * @param isProduction - 本番環境かどうか
 */
export function friendPromptCookieOptions(isProduction: boolean): CookieOptions {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'Lax',
    path: '/',
    maxAge: FRIEND_PROMPT_MAX_AGE,
  };
}
