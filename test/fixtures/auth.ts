import { env } from 'cloudflare:test';

import { signJwt, type UserRole } from '../../src/server/auth/jwt';
import { createDb } from '../../src/server/db/client';
import { users } from '../../src/server/db/schema';

/** テスト用ユーザーの作成条件 */
export type SeedUserOptions = {
  /** ユーザーロール */
  role: UserRole;
  /** 紐付ける講師 ID。省略時は未連携 */
  instructorId?: string | null | undefined;
  /** 表示名。省略時は `テスト${role}` */
  displayName?: string;
  /** 有効状態。省略時は true */
  isActive?: boolean;
  /** LINE ユーザー ID。省略時は `line-` 付きのランダム UUID */
  lineUserId?: string;
};

/**
 * テスト用ユーザーを現在の D1 に作成し、そのユーザーの JWT とユーザー ID を返す。
 * JWT は `env.JWT_SECRET` と `env.JWT_EXPIRES_IN` で署名する。
 *
 * @param options - ユーザーの作成条件
 * @returns 署名済み JWT と作成したユーザー ID
 */
export async function seedUserToken(
  options: SeedUserOptions,
): Promise<{ token: string; userId: string }> {
  const { role, instructorId, displayName = `テスト${role}`, isActive = true } = options;
  const lineUserId = options.lineUserId ?? `line-${crypto.randomUUID()}`;
  const [user] = await createDb(env.DB)
    .insert(users)
    .values({ lineUserId, displayName, role, isActive, instructorId })
    .returning();
  if (!user) throw new Error('テストユーザーの作成に失敗しました');

  const token = await signJwt(
    { userId: user.id, displayName: user.displayName, role, isActive: user.isActive },
    env.JWT_SECRET,
    env.JWT_EXPIRES_IN,
  );
  return { token, userId: user.id };
}

/**
 * テスト用ユーザーを作成し、JWT だけを返す。
 *
 * @param options - ユーザーの作成条件
 * @returns 署名済み JWT
 */
export async function seedToken(options: SeedUserOptions): Promise<string> {
  return (await seedUserToken(options)).token;
}

/**
 * 認証 Cookie を持つリクエストヘッダーを返す。
 *
 * @param token - 認証 JWT
 * @param options - `json: true` で JSON の Content-Type も付ける
 * @returns `headers` を持つ RequestInit
 */
export function authHeader(token: string, options: { json?: boolean } = {}): RequestInit {
  return {
    headers: {
      cookie: `auth-token=${token}`,
      ...(options.json ? { 'Content-Type': 'application/json' } : {}),
    },
  };
}
