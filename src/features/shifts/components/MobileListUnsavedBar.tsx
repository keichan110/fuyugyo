import { useState } from 'react';

import { Group, Modal, Paper, Stack, Text } from '@mantine/core';

import { AppButton } from '@/components/AppButton';

import { AssignmentChangesControl } from './AssignmentChangesControl';
import classes from './ShiftManager.module.css';
import type { useShiftManagerController } from './useShiftManagerController';

type Props = { controller: ReturnType<typeof useShiftManagerController> };

/** スマホの月の一覧で、未保存の変更の確認・取消・下書き保存を一行にまとめて画面下に示す。 */
export function MobileListUnsavedBar({ controller }: Props) {
  const [confirming, setConfirming] = useState(false);
  const busy = controller.upsertMonthly.isPending || controller.isAutoAssigning;
  return (
    <>
      <Paper
        className={classes.listUnsavedBar}
        withBorder
        shadow="lg"
        role="region"
        aria-label="未保存の変更"
        aria-live="polite"
      >
        <Group justify="space-between" wrap="nowrap" gap={4}>
          <Text fw={700} size="sm" className={classes.listUnsavedCount}>
            未保存 {controller.dirtyCount}件
          </Text>
          <Group gap={4} wrap="nowrap">
            <AssignmentChangesControl controller={controller} />
            <AppButton
              size="xs"
              intent="secondary"
              onClick={() => setConfirming(true)}
              disabled={busy}
            >
              取消
            </AppButton>
            <AppButton
              size="xs"
              intent="primary"
              onClick={controller.saveMonthly}
              loading={controller.upsertMonthly.isPending}
              disabled={busy}
            >
              {controller.hasStagedPublicationChanges ? '変更を保存' : '下書きを保存'}
            </AppButton>
          </Group>
        </Group>
      </Paper>
      <Modal
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={`未保存 ${controller.dirtyCount}件をすべて取り消しますか？`}
        centered
      >
        <Stack gap="md">
          <Group justify="flex-end" gap="xs">
            <AppButton intent="secondary" onClick={() => setConfirming(false)}>
              キャンセル
            </AppButton>
            <AppButton
              intent="danger"
              emphasis="high"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
                controller.resetStage();
              }}
            >
              すべて取り消す
            </AppButton>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
