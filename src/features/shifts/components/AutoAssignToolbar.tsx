import { Box, Group, Stack, Text } from '@mantine/core';
import { IconWand } from '@tabler/icons-react';

import { ErrorAlert } from '@/components/AppAlert';
import { AppButton } from '@/components/AppButton';

type AutoAssignToolbarProps = {
  autoAssignMode: boolean;
  selectedDateCount: number;
  /** 自動割当に必要なデータが揃い、開いている種別に必要資格がある */
  canRunAutoAssign: boolean;
  missingCertification: boolean;
  isAutoAssigning: boolean;
  /** 前回の提案がある（実行ボタンを「別の案を出す」にする） */
  hasPreviousProposal: boolean;
  onCancelAutoAssign: () => void;
  onRunAutoAssign: () => void;
};

/**
 * 自動割当モード中だけ表示するカレンダー上部のツールバー。
 * 対象日の案内・キャンセル・実行ボタンと、必要資格なしのエラーを表示する。
 * 通常時の操作（必要人数の一括設定・自動割当の開始）は状況エリアが担う。
 */
export function AutoAssignToolbar({
  autoAssignMode,
  selectedDateCount,
  canRunAutoAssign,
  missingCertification,
  isAutoAssigning,
  hasPreviousProposal,
  onCancelAutoAssign,
  onRunAutoAssign,
}: AutoAssignToolbarProps) {
  if (!autoAssignMode) return null;

  return (
    <>
      <Group justify="space-between" mb="sm" wrap="wrap">
        <Stack gap={2}>
          <Text size="sm" c="brand" fw={600}>
            自動割当する日を選択（{selectedDateCount}日）
          </Text>
          <Text size="xs" c="dimmed">
            必要人数が設定された日だけ選べます
          </Text>
        </Stack>
        <Group gap="xs">
          <AppButton
            intent="secondary"
            size="xs"
            disabled={isAutoAssigning}
            onClick={onCancelAutoAssign}
          >
            キャンセル
          </AppButton>
          <AppButton
            intent={hasPreviousProposal ? 'secondary' : 'primary'}
            size="xs"
            leftSection={<IconWand size={14} />}
            loading={isAutoAssigning}
            disabled={!canRunAutoAssign || selectedDateCount === 0}
            onClick={onRunAutoAssign}
          >
            {hasPreviousProposal ? '別の案を出す' : '割り当て'}
          </AppButton>
        </Group>
      </Group>

      {missingCertification && (
        <Box mb="sm">
          <ErrorAlert>この種別には必要資格が設定されていないため、提案できません。</ErrorAlert>
        </Box>
      )}
    </>
  );
}
