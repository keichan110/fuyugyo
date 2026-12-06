import { useState } from 'react';

import { Divider, Group, Skeleton, Stack, Switch, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { ErrorAlert } from '@/components/AppAlert';
import { FormFooterButtons } from '@/components/FormFooterButtons';

import { useShiftType, useShiftTypes, useUpdateShiftType } from '../queries';
import type { ShiftType } from '../schema';
import { ShiftTypeFormFields } from './ShiftTypeForm';
import { useShiftTypeForm, type ShiftTypeFormValues } from './useShiftTypeForm';

/** 編集対象の詳細を読み込み、揃うまで Skeleton を表示するローダー */
export function ShiftTypeEditForm({
  shiftTypeId,
  onClose,
  onSavingChange,
}: {
  shiftTypeId: string;
  onClose: () => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const { data: detail, isLoading } = useShiftType(shiftTypeId);
  const { data: shiftTypes } = useShiftTypes(false);

  if (isLoading || !detail) {
    return (
      <Stack gap="sm">
        <Skeleton height={36} />
        <Skeleton height={36} />
      </Stack>
    );
  }

  const availableDepartmentCount = shiftTypes?.find((shiftType) => shiftType.id === detail.id)
    ?.availableDepartmentCodes.length;

  return (
    <EditForm
      key={detail.id}
      detail={detail}
      availableDepartmentCount={availableDepartmentCount}
      onClose={onClose}
      {...(onSavingChange ? { onSavingChange } : {})}
    />
  );
}

type EditFormProps = {
  detail: ShiftType;
  availableDepartmentCount: number | undefined;
  onClose: () => void;
  onSavingChange?: (saving: boolean) => void;
};

/**
 * 編集モードのフォーム。種別名・ステータスをローカルで編集し、
 * 保存で初期値との差分だけをまとめて API に反映する。
 * 有効・無効の切り替えは可逆であり、無効化による影響は保存前に表示する。
 */
function EditForm({ detail, availableDepartmentCount, onClose, onSavingChange }: EditFormProps) {
  const form = useShiftTypeForm({ name: detail.name });
  const [active, setActive] = useState(detail.isActive);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = useUpdateShiftType(detail.id);

  const handleSave = async (values: ShiftTypeFormValues) => {
    setSaving(true);
    onSavingChange?.(true);
    setError(null);
    try {
      if (values.name !== detail.name || active !== detail.isActive) {
        await update.mutateAsync({ name: values.name, isActive: active });
      }
      notifications.show({
        color: 'green',
        message: `${values.name}を保存しました`,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'シフト種別の保存に失敗しました');
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  };

  return (
    <form onSubmit={form.onSubmit(handleSave)}>
      <Stack gap="lg">
        <ShiftTypeFormFields form={form} />

        <Divider />

        <Stack gap={4}>
          <Group justify="space-between">
            <Text fw={500} size="sm">
              状態
            </Text>
            <Switch
              checked={active}
              label={active ? '有効' : '無効'}
              onChange={(e) => setActive(e.currentTarget.checked)}
            />
          </Group>
          <Text c="dimmed" size="xs">
            {availableDepartmentCount === undefined
              ? '利用部門を確認中です。'
              : `現在${availableDepartmentCount}部門で利用されています。`}
          </Text>
          {detail.isActive && !active && (
            <Text c="dimmed" size="xs">
              無効にすると、すべての部門で新規のシフト入力には使えなくなります。既存のシフトと部門への割り当ては保持されます。
            </Text>
          )}
        </Stack>

        {error && <ErrorAlert>{error}</ErrorAlert>}

        <FormFooterButtons saving={saving} onCancel={onClose} />
      </Stack>
    </form>
  );
}
