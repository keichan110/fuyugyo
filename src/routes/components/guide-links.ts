import { hasMinimumRole, type MeResponse } from '@/features/auth/schema';

/** 使い方ガイドへのリンク */
export type GuideLink = { href: string; label: string };

const MEMBER_GUIDE: GuideLink = { href: '/manual/member/', label: '使い方ガイド' };
const MANAGER_GUIDE: GuideLink = {
  href: '/manual/manager/',
  label: '使い方ガイド（マネージャー）',
};

/**
 * ログイン済みユーザーに表示する使い方ガイドのリンクを返す。
 * 全員にメンバー向けを、MANAGER 以上にはそれに続けてマネージャー向けを返す。
 *
 * @param role - ログイン中ユーザーのロール
 * @returns 表示順のリンク
 */
export function getGuideLinks(role: MeResponse['role']): GuideLink[] {
  return hasMinimumRole(role, 'MANAGER') ? [MEMBER_GUIDE, MANAGER_GUIDE] : [MEMBER_GUIDE];
}
