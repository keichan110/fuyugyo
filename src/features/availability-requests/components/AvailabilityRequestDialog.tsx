import { useState } from 'react';

import { Group, Modal, Stack, Text } from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import dayjs from 'dayjs';

import { ErrorAlert } from '@/components/AppAlert';
import { AppButton } from '@/components/AppButton';
import { DEPARTMENT_LABELS, type DepartmentCode } from '@/features/departments/schema';

import { useDeleteAvailabilityRequest, useSaveAvailabilityRequest } from '../queries';
import { saveAvailabilityRequestSchema, type AvailabilityRequest } from '../schema';

type Props = {
  opened: boolean;
  departmentCode: DepartmentCode;
  /** 設定済みの依頼。未設定は null */
  request: AvailabilityRequest | null;
  onClose: () => void;
};

/** 3つの日付欄で共通のカレンダー表示設定。ボタンと日付のアクセシブル名を日本語にそろえる。 */
const DATE_FIELD_PROPS = {
  valueFormat: 'YYYY/MM/DD',
  locale: 'ja',
  firstDayOfWeek: 1,
  monthLabelFormat: 'YYYY年M月',
  previousLabel: '前の月',
  nextLabel: '次の月',
  getDayAriaLabel: (date: string) => dayjs(date).format('YYYY年M月D日'),
  clearable: true,
  // 選択後にカレンダーが閉じても、キー操作を元の日付欄から続けられるようにする
  popoverProps: { returnFocus: true },
} as const;

/**
 * 回答依頼の対象開始日・対象終了日・締切日を編集するダイアログ。
 * 設定済みの場合は、確認のうえで取り下げもできる。
 */
export function AvailabilityRequestDialog({ opened, departmentCode, request, onClose }: Props) {
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={request ? 'シフト希望の回答依頼を編集' : 'シフト希望の回答依頼を作成'}
      closeButtonProps={{ 'aria-label': '閉じる' }}
      centered
    >
      <AvailabilityRequestForm
        departmentCode={departmentCode}
        request={request}
        onClose={onClose}
      />
    </Modal>
  );
}

/** ダイアログを開くたびに入力を初期化するため、フォームは本体から分けて開いている間だけ描画する。 */
function AvailabilityRequestForm({ departmentCode, request, onClose }: Omit<Props, 'opened'>) {
  const [startDate, setStartDate] = useState<string | null>(request?.startDate ?? null);
  const [endDate, setEndDate] = useState<string | null>(request?.endDate ?? null);
  const [deadlineDate, setDeadlineDate] = useState<string | null>(request?.deadlineDate ?? null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const save = useSaveAvailabilityRequest();
  const remove = useDeleteAvailabilityRequest();
  const pending = save.isPending || remove.isPending;

  const submit = () => {
    const parsed = saveAvailabilityRequestSchema.safeParse({
      departmentCode,
      startDate,
      endDate,
      deadlineDate,
    });
    if (!parsed.success) {
      setValidationError(parsed.error.issues[0]?.message ?? '入力内容を確認してください');
      return;
    }
    setValidationError(null);
    save.mutate(parsed.data, { onSuccess: onClose });
  };

  return (
    <Stack gap="md">
      <Text size="sm" fw={600}>
        {DEPARTMENT_LABELS[departmentCode]}
      </Text>
      <DatePickerInput
        label="対象開始日"
        value={startDate}
        onChange={setStartDate}
        disabled={pending}
        {...DATE_FIELD_PROPS}
      />
      <DatePickerInput
        label="対象終了日"
        value={endDate}
        onChange={setEndDate}
        disabled={pending}
        {...DATE_FIELD_PROPS}
      />
      <DatePickerInput
        label="締切日"
        description="対象開始日より前の日付を指定します"
        value={deadlineDate}
        onChange={setDeadlineDate}
        disabled={pending}
        {...DATE_FIELD_PROPS}
      />
      {validationError && <ErrorAlert>{validationError}</ErrorAlert>}
      {save.isError && <ErrorAlert>{save.error.message}</ErrorAlert>}
      <Group justify="space-between" gap="xs">
        {request ? (
          <AppButton
            intent="danger"
            size="xs"
            disabled={pending}
            onClick={() => setConfirmingDelete(true)}
          >
            依頼を取り下げる
          </AppButton>
        ) : (
          <span />
        )}
        <Group gap="xs">
          <AppButton intent="secondary" size="xs" disabled={pending} onClick={onClose}>
            キャンセル
          </AppButton>
          <AppButton size="xs" intent="primary" loading={save.isPending} onClick={submit}>
            保存
          </AppButton>
        </Group>
      </Group>
      <Modal
        role="alertdialog"
        opened={confirmingDelete}
        onClose={() => setConfirmingDelete(false)}
        title="回答依頼を取り下げますか？"
        closeButtonProps={{ 'aria-label': '閉じる' }}
        centered
      >
        <Stack gap="md">
          <Text size="sm">取り下げると、締切前の催促通知は送られなくなります。</Text>
          {remove.isError && <ErrorAlert>{remove.error.message}</ErrorAlert>}
          <Group justify="flex-end">
            <AppButton
              intent="secondary"
              disabled={remove.isPending}
              onClick={() => setConfirmingDelete(false)}
            >
              キャンセル
            </AppButton>
            <AppButton
              intent="danger"
              emphasis="high"
              loading={remove.isPending}
              onClick={() => remove.mutate(departmentCode, { onSuccess: onClose })}
            >
              取り下げる
            </AppButton>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
