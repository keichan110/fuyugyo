import { roleSchema } from '@/features/auth/schema';

import type { JwtPayload, UserRole } from './jwt';

/** DB のロールを有効な UserRole に絞り込む。不正値は MEMBER として扱う */
export function toUserRole(role: string): UserRole {
  const parsed = roleSchema.safeParse(role);
  return parsed.success ? parsed.data : 'MEMBER';
}

/** DB から取得した最新のユーザー情報を JWT ペイロードへ変換する */
export function toJwtPayload(user: {
  id: string;
  displayName: string;
  role: string;
  isActive: boolean;
}): JwtPayload {
  return {
    userId: user.id,
    displayName: user.displayName,
    role: toUserRole(user.role),
    isActive: user.isActive,
  };
}
