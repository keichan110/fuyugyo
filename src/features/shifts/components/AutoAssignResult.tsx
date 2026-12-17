import { Group, Stack, Text } from '@mantine/core';
import { IconSparkles } from '@tabler/icons-react';

import type { AutoAssignMetrics } from '../auto-assign/criteria';
import classes from './ShiftManager.module.css';

type AutoAssignResultProps = {
  proposalDayCount: number;
  shortageDays: number;
  metrics: AutoAssignMetrics | null;
};

/** 自動配置の作成結果と、変更前の案に対応する集計を表示する。 */
export function AutoAssignResult({
  proposalDayCount,
  shortageDays,
  metrics,
}: AutoAssignResultProps) {
  return (
    <Stack
      gap="xs"
      mb="sm"
      className={`${classes.autoAssignBar} ${classes.autoAssignResult}`}
      role="status"
    >
      <Group gap="xs" wrap="nowrap">
        <span className={classes.autoAssignResultIcon} aria-hidden="true">
          <IconSparkles size={20} />
        </span>
        <Stack gap={0}>
          <Text size="sm" fw={700}>
            {proposalDayCount}日分の配置案を作成しました
          </Text>
          {shortageDays > 0 && (
            <Text size="xs" c="dimmed">
              人数不足 {shortageDays}日
            </Text>
          )}
        </Stack>
      </Group>
      {metrics && (
        <>
          <dl className={classes.autoAssignMetrics}>
            <div>
              <dt>必要人数を満たした日</dt>
              <dd>
                {metrics.filledDays} / {metrics.proposalDays}
                <span>日</span>
              </dd>
            </div>
            <div>
              <dt>最長連勤</dt>
              <dd>
                {metrics.longestStreak}
                <span>日</span>
              </dd>
            </div>
            <div>
              <dt>要調整の配置</dt>
              <dd>
                {metrics.avoidAssignments}
                <span>件</span>
              </dd>
            </div>
          </dl>
          <Text size="xs" c="dimmed">
            連勤は稼働日で数え、既存の勤務も含みます。勤務不可の人と、同じ日に他の勤務がある人は候補から外しています。
          </Text>
        </>
      )}
    </Stack>
  );
}
