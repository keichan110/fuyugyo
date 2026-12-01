import { useState } from 'react';

import { Modal, Stack, Text } from '@mantine/core';

import { AppButton } from '@/components/AppButton';
import { DEPARTMENT_LABELS, type DepartmentCode } from '@/features/departments/schema';

import { AvailabilityStatusList } from './AvailabilityStatusList';

type AvailabilityStatusControlProps = {
  departmentCode: DepartmentCode;
  /** 対象月（YYYY-MM） */
  month: string;
};

/**
 * 表示中の部門・月の勤務可否の回答状況を、モーダルで確認する入口。
 * 条件は呼び出し元の画面から引き継ぎ、モーダル内では変更できない。
 * 画面遷移しないため、閉じると呼び出し元の編集状態はそのまま残る。
 * @param departmentCode - 集計する部門
 * @param month - 集計する月（YYYY-MM）
 */
export function AvailabilityStatusControl({
  departmentCode,
  month,
}: AvailabilityStatusControlProps) {
  const [opened, setOpened] = useState(false);

  return (
    <>
      <AppButton intent="tertiary" size="compact-xs" px={6} onClick={() => setOpened(true)}>
        勤務可否の回答状況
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
            {DEPARTMENT_LABELS[departmentCode]}・{Number(month.slice(0, 4))}年
            {Number(month.slice(5, 7))}月
          </Text>
          <AvailabilityStatusList departmentCode={departmentCode} month={month} />
        </Stack>
      </Modal>
    </>
  );
}
