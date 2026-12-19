import { Box, Group, Text } from '@mantine/core';

import { AssignmentChangesControl } from './AssignmentChangesControl';
import classes from './ShiftDayView.module.css';
import type { useShiftManagerController } from './useShiftManagerController';

type Props = { controller: ReturnType<typeof useShiftManagerController> };

/** スマホの日の画面で、未保存の件数と差分の確認を画面下に示す。保存と取消は一覧で行う。 */
export function MobileDayUnsavedBar({ controller }: Props) {
  return (
    <Box className={classes.unsavedBar} role="region" aria-label="未保存の変更" aria-live="polite">
      <Group justify="space-between" wrap="nowrap" gap={6}>
        <Text fw={700} size="sm" className={classes.unsavedCount}>
          未保存 {controller.dirtyCount}件
        </Text>
        <AssignmentChangesControl controller={controller} label="差分を見る" />
      </Group>
    </Box>
  );
}
