import { z } from 'zod';

/**
 * 認証 feature の境界スキーマ（isomorphic）。
 * サーバー（`api.ts`）の出力検証とクライアント（`queries.ts`）の表示で共有する。
 */

/** ユーザーロール（ADMIN > MANAGER > MEMBER） */
export const roleSchema = z.enum(['ADMIN', 'MANAGER', 'MEMBER']);

export type Role = z.infer<typeof roleSchema>;

/**
 * ロールの序列。ADMIN > MANAGER > MEMBER。
 * 数値が大きいほど強い権限を表す。サーバー・クライアントの双方がこの定義を共有する。
 */
const ROLE_HIERARCHY: Record<Role, number> = {
  ADMIN: 3,
  MANAGER: 2,
  MEMBER: 1,
};

/**
 * `role` が `required` 以上の権限を持つか判定する。サーバーの認可とクライアントの表示制御で共通に使う。
 *
 * @param role - 判定対象のロール
 * @param required - 要求する最低ロール
 */
export function hasMinimumRole(role: Role, required: Role): boolean {
  return ROLE_HIERARCHY[role] >= ROLE_HIERARCHY[required];
}

/** `GET /api/auth/me` のレスポンス契約。現在ログイン中の User を表す */
export const meResponseSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  pictureUrl: z.string().nullable(),
  role: roleSchema,
  /** リンクされた Instructor の ID（未リンクなら null） */
  instructorId: z.string().nullable(),
  isActive: z.boolean(),
});

export type MeResponse = z.infer<typeof meResponseSchema>;
