import { useState } from 'react';

import { Group, Text } from '@mantine/core';

import { ErrorAlert } from '@/components/AppAlert';
import { AppBadge } from '@/components/AppBadge';
import { AppButton } from '@/components/AppButton';
import type { DepartmentCode } from '@/features/departments/schema';
import { scheduleToday } from '@/lib/schedule-date-range';

import { useAvailabilityRequest } from '../queries';
import { AvailabilityRequestDialog } from './AvailabilityRequestDialog';
import { formatRequestDate } from './format';

/**
 * シフト管理の見出し直下に、部門のシフト希望の回答依頼の概要を表示する。
 * 表示月・勤務種別には依存せず、未設定なら作成、設定済みなら編集の入口を出す。
 * 締切を過ぎた依頼も「期限終了」として残し、編集できる。
 *
 * @param departmentCode - 対象の部門
 */
export function AvailabilityRequestSummary({ departmentCode }: { departmentCode: DepartmentCode }) {
  const query = useAvailabilityRequest(departmentCode);
  const [opened, setOpened] = useState(false);
  const request = query.data?.request ?? null;

  if (query.isError) return <ErrorAlert>{query.error.message}</ErrorAlert>;
  if (!query.data) return null;

  const expired = request !== null && scheduleToday() > request.deadlineDate;
  return (
    <>
      <Group gap="xs" align="center" role="group" aria-label="シフト希望の回答依頼">
        <Text size="sm" fw={600}>
          シフト希望の回答依頼
        </Text>
        {request ? (
          <>
            <Text size="sm">
              対象期間 {formatRequestDate(request.startDate)}〜{formatRequestDate(request.endDate)}
              ・締切 {formatRequestDate(request.deadlineDate)}
            </Text>
            {expired && <AppBadge kind="inactive">期限終了</AppBadge>}
          </>
        ) : (
          <Text size="sm" c="dimmed">
            未設定
          </Text>
        )}
        <AppButton intent="tertiary" size="compact-xs" px={6} onClick={() => setOpened(true)}>
          {request ? '依頼を編集' : '依頼を作成'}
        </AppButton>
      </Group>
      <AvailabilityRequestDialog
        opened={opened}
        departmentCode={departmentCode}
        request={request}
        onClose={() => setOpened(false)}
      />
    </>
  );
}
