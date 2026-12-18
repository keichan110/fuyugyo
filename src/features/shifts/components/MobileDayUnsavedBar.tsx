import { Box, Group, Text } from '@mantine/core';

import { AppButton } from '@/components/AppButton';

import { AssignmentChangesControl } from './AssignmentChangesControl';
import classes from './ShiftDayView.module.css';
import type { useShiftManagerController } from './useShiftManagerController';

type Props = { controller: ReturnType<typeof useShiftManagerController> };

/** スマホの日の画面で、未保存の変更の確認・取消・下書き保存を一行にまとめて画面下に示す。 */
export function MobileDayUnsavedBar({ controller }: Props) {
  const busy = controller.upsertMonthly.isPending || controller.isAutoAssigning;
  return (
    <Box className={classes.unsavedBar} role="region" aria-label="未保存の変更" aria-live="polite">
      <Group justify="space-between" wrap="nowrap" gap={6}>
        <Text fw={700} size="sm" className={classes.unsavedCount}>
          未保存 {controller.dirtyCount}件
        </Text>
        <Group gap={6} wrap="nowrap">
          <AssignmentChangesControl controller={controller} />
          <AppButton size="xs" intent="secondary" onClick={controller.resetStage} disabled={busy}>
            取消
          </AppButton>
          <AppButton
            size="xs"
            intent="primary"
            onClick={controller.saveMonthly}
            loading={controller.upsertMonthly.isPending}
            disabled={busy}
          >
            下書きを保存
          </AppButton>
        </Group>
      </Group>
    </Box>
  );
}
