import { Group, SimpleGrid, Stack, Text } from '@mantine/core';

import { AppBadge } from '@/components/AppBadge';
import { AppButton } from '@/components/AppButton';
import type { RequestProgress } from '@/features/availabilities/request-progress';
import { DEPARTMENT_LABELS } from '@/features/departments/schema';
import { shortDateLabel } from '@/features/shifts/view-utils';

import { getDeadlineStatus } from '../request-dates';
import type { MyAvailabilityRequest } from '../schema';
import { formatRequestDate } from './format';

/**
 * シフト希望の入力画面に出す、本人が対象の部門別の回答依頼の一覧。
 * 部門ごとに対象期間・回答締切・表示月の回答状況を示し、未入力日はまとめて勤務可にできる。
 * 締切を過ぎても入力は続けられる。
 *
 * @param requests - 表示順に並んだ、表示月に重なる依頼
 * @param today - 日本時間の今日
 * @param month - 表示月（YYYY-MM）
 * @param getProgress - 依頼の回答状況。取得中・取得失敗で確定できない場合は null
 * @param onFill - 未入力日を勤務可にする操作
 */
export function MyAvailabilityRequests({
  requests,
  today,
  month,
  getProgress,
  onFill,
}: {
  requests: readonly MyAvailabilityRequest[];
  today: string;
  month: string;
  getProgress: (request: MyAvailabilityRequest) => RequestProgress | null;
  onFill: (dates: readonly string[]) => void;
}) {
  const monthLabel = `${Number(month.slice(5, 7))}月`;

  return (
    <Stack gap="xs" component="section" aria-label="回答依頼">
      <Text fw={600} size="sm">
        回答依頼
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        {requests.map((request) => {
          const progress = getProgress(request);
          return (
            <Stack
              key={request.departmentCode}
              gap={4}
              p="xs"
              bd="1px solid var(--mantine-color-default-border)"
              style={{ borderRadius: 'var(--mantine-radius-default)' }}
            >
              <Text fw={600}>{DEPARTMENT_LABELS[request.departmentCode]}</Text>
              <Text size="sm">
                対象期間 {formatRequestDate(request.startDate)}〜
                {formatRequestDate(request.endDate)}
              </Text>
              <DeadlineLine deadlineDate={request.deadlineDate} today={today} />
              {progress && (
                <RequestProgressLine progress={progress} monthLabel={monthLabel} onFill={onFill} />
              )}
            </Stack>
          );
        })}
      </SimpleGrid>
    </Stack>
  );
}

/** 締切の状態に応じた締切の表示。 */
function DeadlineLine({ deadlineDate, today }: { deadlineDate: string; today: string }) {
  const status = getDeadlineStatus(deadlineDate, today);

  switch (status.kind) {
    case 'open':
      return <Text size="sm">回答締切 {formatRequestDate(deadlineDate)}</Text>;
    case 'soon':
      return (
        <Group gap={6}>
          <AppBadge kind="warning">締切間近</AppBadge>
          <Text size="sm">
            あと{status.remainingDays}日・{shortDateLabel(deadlineDate)}まで
          </Text>
        </Group>
      );
    case 'today':
      return (
        <Group gap={6}>
          <AppBadge kind="warning">本日締切</AppBadge>
          <Text size="sm">{shortDateLabel(deadlineDate)}まで</Text>
        </Group>
      );
    case 'passed':
      return (
        <Stack gap={2}>
          <Text size="sm">回答締切 {formatRequestDate(deadlineDate)}</Text>
          <Text size="sm" c="orange.8">
            締切を過ぎました。変更がある場合は管理者にもお伝えください。
          </Text>
        </Stack>
      );
  }
}

/** 表示月の回答状況と、未入力日の一括操作。 */
function RequestProgressLine({
  progress,
  monthLabel,
  onFill,
}: {
  progress: RequestProgress;
  monthLabel: string;
  onFill: (dates: readonly string[]) => void;
}) {
  switch (progress.kind) {
    case 'no-target':
      return <Text size="sm">{monthLabel}に入力できる対象日はありません</Text>;
    case 'answered':
      return <Text size="sm">{monthLabel}分 回答済み</Text>;
    case 'unsaved':
      return <Text size="sm">{monthLabel}分 入力済み・未保存</Text>;
    case 'unfilled':
      return (
        <Stack gap={6} align="flex-start">
          <Text size="sm" fw={600}>
            {monthLabel}の対象日で未入力 {progress.dates.length}日
          </Text>
          <AppButton intent="secondary" size="xs" onClick={() => onFill(progress.dates)}>
            未入力の{progress.dates.length}日を勤務可にする
          </AppButton>
        </Stack>
      );
  }
}
