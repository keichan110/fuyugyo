import { Group, Stack, Text } from '@mantine/core';
import { IconRefresh, IconSparkles } from '@tabler/icons-react';

import { AppButton } from '@/components/AppButton';

import classes from './ShiftManager.module.css';

type AutoAssignToolbarProps = {
  autoAssignMode: boolean;
  selectedDateCount: number;
  replacedDateCount: number;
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
  replacedDateCount,
  canRunAutoAssign,
  missingCertification,
  isAutoAssigning,
  hasPreviousProposal,
  onCancelAutoAssign,
  onRunAutoAssign,
}: AutoAssignToolbarProps) {
  if (!autoAssignMode) return null;

  return (
    <Stack
      gap="xs"
      mb="sm"
      className={classes.autoAssignBar}
      data-processing={isAutoAssigning || undefined}
    >
      <Group justify="space-between" align="flex-start" wrap="wrap">
        <Stack gap={4}>
          <Text size="sm" fw={700}>
            配置案の対象 {selectedDateCount}日
          </Text>
          <Text size="xs" role="status">
            {isAutoAssigning
              ? '配置案をつくっています…'
              : '必要人数・資格・勤務希望をもとに、インストラクターの配置案をつくります。'}
          </Text>
          {replacedDateCount > 0 && (
            <Group gap={6} wrap="nowrap" align="flex-start">
              <IconRefresh size={14} className={classes.autoAssignNoteIcon} aria-hidden />
              <Text size="xs">
                うち <strong>{replacedDateCount}日</strong>は、現在の配置と備考を案で置き換えます。
              </Text>
            </Group>
          )}
        </Stack>
        <Stack gap={6} align="stretch">
          <AppButton
            intent="primary"
            className={classes.autoAssignAction}
            size="xs"
            leftSection={<IconSparkles size={16} />}
            loading={isAutoAssigning}
            disabled={!canRunAutoAssign || selectedDateCount === 0}
            onClick={onRunAutoAssign}
          >
            {hasPreviousProposal ? '別の案をつくる' : '配置案をつくる'}
          </AppButton>
          <AppButton
            intent="tertiary"
            size="xs"
            disabled={isAutoAssigning}
            onClick={onCancelAutoAssign}
          >
            キャンセル
          </AppButton>
        </Stack>
      </Group>

      {missingCertification ? (
        <Text size="xs" fw={600} role="alert">
          配置案をつくるには、この種別の必要資格を設定してください。
        </Text>
      ) : (
        <Text size="xs" c="dimmed">
          日付を押して対象を調整できます。できた案はカレンダーで確認し、下書きに保存できます。
        </Text>
      )}
    </Stack>
  );
}
