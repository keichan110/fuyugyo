import { useState } from 'react';

import { Modal, Stack, Text } from '@mantine/core';

import { AppButton } from '@/components/AppButton';
import { DEPARTMENT_LABELS, type DepartmentCode } from '@/features/departments/schema';

import { AvailabilityStatusList } from './AvailabilityStatusList';

type AvailabilityStatusControlProps = {
  departmentCode: DepartmentCode;
  /** 集計の開始日（YYYY-MM-DD） */
  from: string;
  /** 集計の終了日（YYYY-MM-DD） */
  to: string;
  /** モーダルに表示する対象期間の表記（例: `2027年1月`、`1/20〜1/31`） */
  periodLabel: string;
  /** 対象期間が確定するまでなど、開けないとき true */
  disabled?: boolean;
};

/**
 * 部門・期間の勤務可否の回答状況を、モーダルで確認する入口。
 * 条件は呼び出し元の画面から引き継ぎ、モーダル内では変更できない。
 * 画面遷移しないため、閉じると呼び出し元の編集状態はそのまま残る。
 * @param departmentCode - 集計する部門
 * @param from - 集計の開始日（YYYY-MM-DD）
 * @param to - 集計の終了日（YYYY-MM-DD）
 * @param periodLabel - モーダルに表示する対象期間の表記
 * @param disabled - 開けないとき true
 */
export function AvailabilityStatusControl({
  departmentCode,
  from,
  to,
  periodLabel,
  disabled = false,
}: AvailabilityStatusControlProps) {
  const [opened, setOpened] = useState(false);

  return (
    <>
      <AppButton intent="secondary" size="xs" disabled={disabled} onClick={() => setOpened(true)}>
        回答状況を見る
      </AppButton>
      <Modal
        opened={opened}
        onClose={() => setOpened(false)}
        title="勤務可否の回答状況"
        closeButtonProps={{ 'aria-label': '閉じる' }}
        centered
      >
        <Stack gap="sm">
          <Text size="sm" fw={600}>
            {DEPARTMENT_LABELS[departmentCode]}・{periodLabel}
          </Text>
          <AvailabilityStatusList departmentCode={departmentCode} from={from} to={to} />
        </Stack>
      </Modal>
    </>
  );
}
