import { describe, expect, it } from 'vitest';

import { hasMinimumRole, roleSchema, type Role } from '../src/features/auth/schema';

/**
 * ロール階層の判定（サーバー・クライアント共通の定義）のテスト。
 * 本番でサーバー上の認可にも使われるため Workers 環境で直接読み込む。
 */
describe('hasMinimumRole', () => {
  const cases: Array<[Role, Role, boolean]> = [
    ['ADMIN', 'ADMIN', true],
    ['ADMIN', 'MANAGER', true],
    ['ADMIN', 'MEMBER', true],
    ['MANAGER', 'ADMIN', false],
    ['MANAGER', 'MANAGER', true],
    ['MANAGER', 'MEMBER', true],
    ['MEMBER', 'ADMIN', false],
    ['MEMBER', 'MANAGER', false],
    ['MEMBER', 'MEMBER', true],
  ];

  it.each(cases)('%s は最低ロール %s に対して %s', (role, required, expected) => {
    expect(hasMinimumRole(role, required)).toBe(expected);
  });
});

describe('roleSchema', () => {
  it.each(['ADMIN', 'MANAGER', 'MEMBER'])('%s を受け付ける', (role) => {
    expect(roleSchema.safeParse(role).success).toBe(true);
  });

  it.each(['OWNER', 'admin', '', null, undefined, 1])('未知の値 %j を拒否する', (role) => {
    expect(roleSchema.safeParse(role).success).toBe(false);
  });
});
