import { NavLink, Stack } from '@mantine/core';

import type { MeResponse } from '@/features/auth/schema';

import { getGuideLinks } from './guide-links';

/** モバイル用ドロワーの、使い方ガイドへのリンク。アカウント欄の手前に置く。 */
export function MobileGuideLinks({ user }: { user: MeResponse }) {
  return (
    <Stack gap={4}>
      {getGuideLinks(user.role).map(({ href, label }) => (
        // ガイドは SPA の外の静的ページのため、ルーターを介さず通常のリンクで開く
        <NavLink key={href} href={href} label={label} variant="light" />
      ))}
    </Stack>
  );
}
