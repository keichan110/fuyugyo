import { Group, SimpleGrid, Stack, Text } from '@mantine/core';

import { AppBadge } from '@/components/AppBadge';
import { isDeadlinePassed } from '@/features/availabilities/request-period';
import { DEPARTMENT_LABELS } from '@/features/departments/schema';

import type { MyAvailabilityRequest } from '../schema';
import { formatRequestDate } from './format';

/**
 * シフト希望の入力画面に出す、本人が対象の部門別の回答依頼の一覧。
 * 部門ごとに対象期間と回答締切を示し、日本時間で締切日の翌日からは「締切済み」を付ける。
 * 設定が取り下げられるか上書きされるまで、対象期間の終了後も表示する。
 *
 * @param props - 部門コード順の依頼と、日本時間の今日
 */
export function MyAvailabilityRequests({
  requests,
  today,
}: {
  requests: readonly MyAvailabilityRequest[];
  today: string;
}) {
  return (
    <Stack gap="xs" component="section" aria-label="回答依頼">
      <Text fw={600} size="sm">
        回答依頼
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        {requests.map((request) => (
          <Stack
            key={request.departmentCode}
            gap={2}
            p="xs"
            bd="1px solid var(--mantine-color-default-border)"
            style={{ borderRadius: 'var(--mantine-radius-default)' }}
          >
            <Text fw={600}>{DEPARTMENT_LABELS[request.departmentCode]}</Text>
            <Text size="sm">
              対象期間 {formatRequestDate(request.startDate)}〜{formatRequestDate(request.endDate)}
            </Text>
            <Group gap={6}>
              <Text size="sm">回答締切 {formatRequestDate(request.deadlineDate)}</Text>
              {isDeadlinePassed(request.deadlineDate, today) && (
                <AppBadge kind="inactive" muted>
                  締切済み
                </AppBadge>
              )}
            </Group>
          </Stack>
        ))}
      </SimpleGrid>
    </Stack>
  );
}
