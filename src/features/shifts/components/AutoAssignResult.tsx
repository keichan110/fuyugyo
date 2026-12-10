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
              <dt>要調整日の配置</dt>
              <dd>
                {metrics.avoidAssignments}
                <span>件</span>
              </dd>
            </div>
            <div>
              <dt>{metrics.instructorsWithLongStreak === 0 ? '4連勤なし' : '4連勤以上'}</dt>
              <dd>
                {metrics.instructorsWithLongStreak}
                <span>人</span>
              </dd>
            </div>
            <div>
              <dt>勤務日数の差</dt>
              <dd>
                {metrics.workDaySpread ?? '—'}
                {metrics.workDaySpread !== null && <span>日</span>}
              </dd>
            </div>
          </dl>
          <Stack gap={3}>
            <Text size="xs" c="dimmed">
              連勤と勤務日数は、この部門のシーズン勤務を案と合わせて集計しています。
            </Text>
            <Text size="xs" c="dimmed">
              勤務不可の人と、他部門を含め同日に別の枠がある人は、候補から除外しました。
            </Text>
          </Stack>
        </>
      )}
    </Stack>
  );
}
