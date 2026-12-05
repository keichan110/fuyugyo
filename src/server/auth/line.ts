/**
 * LINE Login (OAuth 2.1) クライアント。
 * 認証 URL 生成・state 検証・トークン交換・プロフィール取得を提供する。
 * シークレット等は呼び出し側が `c.env` から渡す（モジュールはステートレス）。
 */

import { captureExternalApiError } from '@/server/sentry';

const TOKEN_ENDPOINT = 'https://api.line.me/oauth2/v2.1/token';
const PROFILE_ENDPOINT = 'https://api.line.me/v2/profile';
const FRIENDSHIP_ENDPOINT = 'https://api.line.me/friendship/v1/status';

/** LINE 認証に必要な設定（`c.env` から組み立てる） */
export type LineConfig = {
  channelId: string;
  channelSecret: string;
  /** コールバック URL（例: `${APP_URL}/api/auth/line/callback`） */
  callbackUrl: string;
};

/** LINE ユーザープロフィール */
export type LineUserProfile = {
  userId: string;
  displayName: string;
  pictureUrl?: string;
};

/** state に使う文字種 */
const STATE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * CSRF 防止用のランダムな state 文字列を生成する。
 *
 * @param length - 文字列長（デフォルト 32）
 */
export function generateState(length = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let result = '';
  for (const byte of bytes) {
    result += STATE_CHARS[byte % STATE_CHARS.length];
  }
  return result;
}

/**
 * LINE 認証画面へのリダイレクト URL を生成する。
 * 招待トークンがある場合は state に `:` 区切りで埋め込み、コールバックで取り出す。
 *
 * @param config - LINE 設定
 * @param state - CSRF 防止用 state
 * @param inviteToken - 招待トークン（招待経由の場合）
 * @param options - `forceConsent` が true なら `prompt=consent` を付け、同意済みユーザーにも同意画面と友だち追加の確認画面を出す
 */
export function buildLineAuthUrl(
  config: LineConfig,
  state: string,
  inviteToken?: string,
  options?: { forceConsent?: boolean },
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.channelId,
    redirect_uri: config.callbackUrl,
    state: inviteToken ? `${state}:${inviteToken}` : state,
    scope: 'profile openid',
    ui_locales: 'ja-JP',
    // 公式アカウントの友だち追加を促す（チャネル連携が済んでいれば同意画面の後に確認画面が表示される）
    bot_prompt: 'aggressive',
  });
  if (options?.forceConsent) {
    // 同意済みユーザーにも同意画面と友だち追加の確認画面を出すため
    params.set('prompt', 'consent');
  }
  return `https://access.line.me/oauth2/v2.1/authorize?${params.toString()}`;
}

/** state 検証結果 */
export type StateValidation = {
  isValid: boolean;
  inviteToken?: string;
};

/**
 * コールバックで受信した state を検証し、招待トークンを取り出す。
 *
 * @param receivedState - コールバックの state（`state` または `state:invite`）
 * @param expectedState - Cookie に保存した state
 */
export function validateState(receivedState: string, expectedState: string): StateValidation {
  if (!(receivedState && expectedState)) {
    return { isValid: false };
  }

  if (receivedState.includes(':')) {
    const [state, inviteToken] = receivedState.split(':');
    return inviteToken
      ? { isValid: state === expectedState, inviteToken }
      : { isValid: state === expectedState };
  }

  return { isValid: receivedState === expectedState };
}

/**
 * 認証コードをアクセストークンに交換する。
 *
 * @returns アクセストークン。失敗時は null
 */
export async function exchangeCodeForToken(
  config: LineConfig,
  code: string,
): Promise<string | null> {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.callbackUrl,
    client_id: config.channelId,
    client_secret: config.channelSecret,
  });

  const response = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  if (!response.ok) {
    // 使用済み・期限切れコードは再ログインで解消するため、400 の invalid_grant だけ除外する。
    const body: unknown = await response.json().catch(() => null);
    const invalidGrant =
      response.status === 400 &&
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      body.error === 'invalid_grant';
    if (!invalidGrant) captureExternalApiError(TOKEN_ENDPOINT, response.status);
    return null;
  }

  const data = (await response.json()) as { access_token?: string };
  return data.access_token ?? null;
}

/**
 * アクセストークンで LINE ユーザープロフィールを取得する。
 *
 * @returns プロフィール。失敗時は null
 */
export async function fetchLineUserProfile(accessToken: string): Promise<LineUserProfile | null> {
  const response = await fetch(PROFILE_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    captureExternalApiError(PROFILE_ENDPOINT, response.status);
    return null;
  }

  const data = (await response.json()) as {
    userId?: string;
    displayName?: string;
    pictureUrl?: string;
  };

  if (!(data.userId && data.displayName)) {
    return null;
  }

  return data.pictureUrl
    ? {
        userId: data.userId,
        displayName: data.displayName,
        pictureUrl: data.pictureUrl,
      }
    : { userId: data.userId, displayName: data.displayName };
}

/**
 * アクセストークンで、LINE 公式アカウントとの友だち状態を取得する。
 *
 * @returns 友だちなら true、そうでなければ false。取得失敗・想定外のレスポンスは null
 */
export async function fetchLineFriendship(accessToken: string): Promise<boolean | null> {
  const response = await fetch(FRIENDSHIP_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    captureExternalApiError(FRIENDSHIP_ENDPOINT, response.status);
    return null;
  }

  const body: unknown = await response.json().catch(() => null);
  if (
    typeof body === 'object' &&
    body !== null &&
    'friendFlag' in body &&
    typeof body.friendFlag === 'boolean'
  ) {
    return body.friendFlag;
  }
  return null;
}
