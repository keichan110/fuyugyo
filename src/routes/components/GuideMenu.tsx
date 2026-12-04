import { ActionIcon, Menu } from '@mantine/core';
import { IconHelp } from '@tabler/icons-react';

import type { MeResponse } from '@/features/auth/schema';

import { getGuideLinks } from './guide-links';

/** ヘッダーのアバターの隣に置く、使い方ガイドへのリンクを開く「？」メニュー（PC 用） */
export function GuideMenu({ user }: { user: MeResponse }) {
  return (
    <Menu width={240} position="bottom-end">
      <Menu.Target>
        <ActionIcon
          variant="transparent"
          c="inherit"
          size={40}
          aria-label="使い方ガイド"
          title="使い方ガイド"
        >
          <IconHelp size={24} stroke={1.75} aria-hidden />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {getGuideLinks(user.role).map(({ href, label }) => (
          // ガイドは SPA の外の静的ページのため、ルーターを介さず通常のリンクで開く
          <Menu.Item key={href} component="a" href={href}>
            {label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
