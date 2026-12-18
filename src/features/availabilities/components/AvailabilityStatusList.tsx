import { Stack, Table, Text } from '@mantine/core';
import { IconCalendarOff, IconUsers } from '@tabler/icons-react';

import { ErrorAlert } from '@/components/AppAlert';
import { AppBadge } from '@/components/AppBadge';
import { AppButton } from '@/components/AppButton';
import { AppTable } from '@/components/AppTable';
import { ListEmptyState } from '@/components/ListEmptyState';
import { TableRowsSkeleton } from '@/components/TableRowsSkeleton';
import type { DepartmentCode } from '@/features/departments/schema';
import { addDays } from '@/features/shifts/view-utils';

import { useAvailabilityStatus } from '../queries';
import { UnansweredDaysGrid } from './UnansweredDaysGrid';

type AvailabilityStatusListProps = {
  departmentCode: DepartmentCode;
  /** 集計の開始日（YYYY-MM-DD） */
  from: string;
  /** 集計の終了日（YYYY-MM-DD） */
  to: string;
};

/** 開始日から終了日までの全日付を昇順で返す。 */
function listDates(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/**
 * 指定期間の回答状況を取得し、インストラクターごとの未入力日を一覧する。
 * @param departmentCode - 集計する部門
 * @param from - 集計の開始日（YYYY-MM-DD）
 * @param to - 集計の終了日（YYYY-MM-DD）
 */
export function AvailabilityStatusList({ departmentCode, from, to }: AvailabilityStatusListProps) {
  const status = useAvailabilityStatus(departmentCode, from, to);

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
        <ErrorAlert w="100%">{status.error?.message}</ErrorAlert>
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
  if (!status.data) return null;
  if (status.data.countFrom === null) {
    return (
      <ListEmptyState
        icon={<IconCalendarOff size={32} stroke={1.5} />}
        title="集計対象の日がありません"
        description="当日以前の日は集計しません。明日以降の日がある期間を指定してください。"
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

  const days = listDates(from, to);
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
