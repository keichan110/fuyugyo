import { Container, Stack, Title } from '@mantine/core';
import { IconLock } from '@tabler/icons-react';
import { createFileRoute, redirect } from '@tanstack/react-router';

import { ListEmptyState } from '@/components/ListEmptyState';
import { ensureAuthenticated } from '@/features/auth/auth-guard';
import { useMe } from '@/features/auth/queries';
import { AvailabilityCalendar } from '@/features/availabilities/components/AvailabilityCalendar';
import { scheduleToday } from '@/lib/schedule-date-range';

/** シフト希望ページの検索パラメータ。 */
type AvailabilitiesSearch = {
  /** 初期表示する月（YYYY-MM） */
  month: string;
};

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** 本人が勤務可・要調整・勤務不可を月単位で申告するページ。 */
export const Route = createFileRoute('/availabilities')({
  validateSearch: (search: Record<string, unknown>): AvailabilitiesSearch => ({
    month:
      typeof search.month === 'string' && MONTH_PATTERN.test(search.month)
        ? search.month
        : scheduleToday().slice(0, 7),
  }),
  beforeLoad: async ({ context, location }) => {
    const result = await ensureAuthenticated(
      context.queryClient,
      location.pathname + location.searchStr,
    );
    if (!result.authenticated) throw redirect({ to: result.loginTo });
  },
  component: AvailabilitiesPage,
});

function AvailabilitiesPage() {
  const search = Route.useSearch();
  const { data: user } = useMe();

  return (
    <Container size="sm" py="md">
      <Stack gap="md">
        <Title order={2}>シフト希望</Title>
        {user?.instructorId && (
          <AvailabilityCalendar key={user.instructorId} initialMonth={search.month} />
        )}
        {/* ナビは無効化しているが、URL 直打ちや紐付け解除後の再表示で到達するため案内を出す */}
        {user && !user.instructorId && (
          <ListEmptyState
            icon={<IconLock size={32} stroke={1.5} />}
            title="インストラクターへの紐付けが必要です"
            description="シフト希望を登録するには、アカウントをインストラクターに紐付ける必要があります。インストラクターの方は、管理者に連携を依頼してください。"
          />
        )}
      </Stack>
    </Container>
  );
}
