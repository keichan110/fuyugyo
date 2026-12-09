import { useState } from 'react';

import { Box, Flex, Group, Stack, Text, TextInput } from '@mantine/core';
import { IconWand } from '@tabler/icons-react';

import { ErrorAlert } from '@/components/AppAlert';
import { AppButton } from '@/components/AppButton';

import { DATE_RANGE_PROBLEM_MESSAGES, validateDateRange } from './auto-assign-range';

type AutoAssignToolbarProps = {
  autoAssignMode: boolean;
  /** 表示中の月の日付（YYYY-MM-DD）。期間入力の範囲に使う */
  days: readonly string[];
  selectedDateCount: number;
  /** 期間選択で見つかった必要人数未設定の日数。期間を適用していないときは null */
  unsetCount: number | null;
  /** 選択中の日のうち、割当案で既存の配置・備考が置き換わる日数 */
  replacedDateCount: number;
  onSelectRange: (start: string, end: string) => void;
  onClearSelection: () => void;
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
 * 期間（開始日・終了日）による一括選択、対象日の案内・選択解除・キャンセル・実行ボタンと、
 * 必要資格なしのエラーを表示する。
 * 通常時の操作（必要人数の一括設定・自動割当の開始）は状況エリアが担う。
 */
export function AutoAssignToolbar({
  autoAssignMode,
  days,
  selectedDateCount,
  unsetCount,
  replacedDateCount,
  onSelectRange,
  onClearSelection,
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
          <Text size="sm" c="brand" fw={600} aria-live="polite">
            自動割当する日を選択（{selectedDateCount}日）
            {unsetCount !== null && unsetCount > 0 && (
              <Text span size="xs" c="dimmed" fw={400}>
                {' '}
                ／ 期間内の必要人数未設定 {unsetCount}日
              </Text>
            )}
          </Text>
          <Text size="xs" c="dimmed">
            必要人数が設定された日だけ選べます
            {unsetCount !== null && unsetCount > 0 && '（人数は必要人数の設定で入力します）'}
          </Text>
        </Stack>
        <Group gap="xs">
          <AppButton
            intent="secondary"
            size="xs"
            disabled={isAutoAssigning || selectedDateCount === 0}
            onClick={onClearSelection}
          >
            選択解除
          </AppButton>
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

      <DateRangeControls days={days} disabled={isAutoAssigning} onSelectRange={onSelectRange} />

      {replacedDateCount > 0 && (
        <Text size="xs" c="dimmed" mb="sm" role="status">
          選択した日のうち{replacedDateCount}日は既存の配置・備考があり、割当案で置き換わります。
        </Text>
      )}

      {missingCertification && (
        <Box mb="sm">
          <ErrorAlert>この種別には必要資格が設定されていないため、提案できません。</ErrorAlert>
        </Box>
      )}
    </>
  );
}

/**
 * 開始日・終了日と「期間内の日を選択」ボタン。PC では横並び、モバイルでは日付欄の下にボタンを置く。
 * 入力は空欄で始まり、適用できない入力（空欄・月外・逆順）ではボタンを無効にする。
 */
function DateRangeControls({
  days,
  disabled,
  onSelectRange,
}: {
  days: readonly string[];
  disabled: boolean;
  onSelectRange: (start: string, end: string) => void;
}) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const problem = validateDateRange(start, end, days);
  const min = days[0];
  const max = days.at(-1);
  // 空欄は入力途中として扱い、入力済みの値が不正なときだけ理由を示す
  const message = problem && problem !== 'empty' ? DATE_RANGE_PROBLEM_MESSAGES[problem] : null;

  return (
    <Box mb="sm">
      <Flex
        direction={{ base: 'column', sm: 'row' }}
        align={{ base: 'stretch', sm: 'flex-end' }}
        gap="xs"
      >
        <Group gap="xs" grow wrap="nowrap">
          <TextInput
            type="date"
            size="xs"
            label="開始日"
            min={min}
            max={max}
            value={start}
            disabled={disabled}
            onChange={(event) => setStart(event.currentTarget.value)}
          />
          <TextInput
            type="date"
            size="xs"
            label="終了日"
            min={min}
            max={max}
            value={end}
            disabled={disabled}
            onChange={(event) => setEnd(event.currentTarget.value)}
          />
        </Group>
        <AppButton
          intent="secondary"
          size="xs"
          disabled={disabled || problem !== null}
          onClick={() => onSelectRange(start, end)}
        >
          期間内の日を選択
        </AppButton>
      </Flex>
      {message && (
        <Text size="xs" c="red" mt={4} role="alert">
          {message}
        </Text>
      )}
    </Box>
  );
}
