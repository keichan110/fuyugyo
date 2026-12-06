import { Container } from '@mantine/core';
import { createFileRoute } from '@tanstack/react-router';

import { requireAuthenticated } from '@/features/auth/auth-guard';
import { NotificationHistory } from '@/features/notifications/components/NotificationHistory';

/** 本人宛てのお知らせの履歴（`/notifications`）。ログイン中の全ロールが利用する。 */
export const Route = createFileRoute('/notifications')({
  beforeLoad: async (args) => {
    await requireAuthenticated(args);
  },
  component: NotificationsPage,
});

function NotificationsPage() {
  return (
    <Container size="sm" py="md">
      <NotificationHistory />
    </Container>
  );
}
