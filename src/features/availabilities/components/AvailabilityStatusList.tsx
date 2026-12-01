import { Stack, Table, Text } from '@mantine/core';
import { IconCalendarOff, IconUsers } from '@tabler/icons-react';

import { ErrorAlert } from '@/components/AppAlert';
import { AppBadge } from '@/components/AppBadge';
import { AppButton } from '@/components/AppButton';
import { AppTable } from '@/components/AppTable';
import { ListEmptyState } from '@/components/ListEmptyState';
import { TableRowsSkeleton } from '@/components/TableRowsSkeleton';
import type { DepartmentCode } from '@/features/departments/schema';
import { monthDays, monthLastDate } from '@/features/shifts/components/shift-manager-utils';

import { useAvailabilityStatus } from '../queries';
import { UnansweredDaysGrid } from './UnansweredDaysGrid';

type AvailabilityStatusListProps = {
  departmentCode: DepartmentCode;
  /** 対象月（YYYY-MM） */
  month: string;
};

/**
 * 対象月の初日から末日までの回答状況を取得し、インストラクターごとの未入力日を一覧する。
 * @param departmentCode - 集計する部門
 * @param month - 集計する月（YYYY-MM）
 */
export function AvailabilityStatusList({ departmentCode, month }: AvailabilityStatusListProps) {
  const status = useAvailabilityStatus(departmentCode, `${month}-01`, monthLastDate(month));

  if (status.isPending) {
    return (
      <Stack gap="xs">
        <Text size="sm" c="dimmed" role="status">
          読み込み中…
        </Text>
        <TableRowsSkeleton />
      </Stack>
    );
  }
  if (status.isError) {
    return (
      <Stack gap="xs" align="flex-start">
        <ErrorAlert w="100%">{status.error.message}</ErrorAlert>
        <AppButton
          intent="secondary"
          size="xs"
          loading={status.isFetching}
          onClick={() => void status.refetch()}
        >
          再試行
        </AppButton>
      </Stack>
    );
  }
  if (status.data.countFrom === null) {
    return (
      <ListEmptyState
        icon={<IconCalendarOff size={32} stroke={1.5} />}
        title="集計対象の日がありません"
        description="過去の日は集計しません。今日以降の日がある月を表示してください。"
      />
    );
  }
  if (status.data.instructors.length === 0) {
    return (
      <ListEmptyState
        icon={<IconUsers size={32} stroke={1.5} />}
        title="対象のインストラクターがいません"
        description="この部門の資格を持つ在籍中のインストラクターが対象です。"
      />
    );
  }

  const days = monthDays(month);
  return (
    <AppTable minWidth={280} horizontalSpacing="xs">
      <Table.Thead>
        <Table.Tr>
          <Table.Th>氏名</Table.Th>
          <Table.Th colSpan={2}>未入力日数</Table.Th>
          <Table.Th>LINE</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {status.data.instructors.map((instructor) => (
          <Table.Tr key={instructor.instructorId}>
            <Table.Td>
              <Text size="sm">{instructor.name}</Text>
            </Table.Td>
            <Table.Td ta="right" style={{ whiteSpace: 'nowrap' }}>
              <Text size="sm">{instructor.unansweredCount}日</Text>
            </Table.Td>
            <Table.Td>
              <UnansweredDaysGrid days={days} unansweredDates={instructor.unansweredDates} />
            </Table.Td>
            <Table.Td style={{ whiteSpace: 'nowrap' }}>
              <AppBadge kind={instructor.lineLinked ? 'active' : 'warning'}>
                {instructor.lineLinked ? '連携済み' : '未連携'}
              </AppBadge>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </AppTable>
  );
}
