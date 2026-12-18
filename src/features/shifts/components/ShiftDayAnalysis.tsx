import { useMemo } from 'react';

import { Box, SegmentedControl, Stack, Text } from '@mantine/core';

import { getDepartmentAppearance } from '@/features/departments/appearance';

import { buildAssignmentReview } from './assignment-review';
import { MonthlyAssignmentReview } from './MonthlyAssignmentReview';
import { MonthlyPlacementChart } from './MonthlyPlacementChart';
import { MonthlyStaffingSummary } from './MonthlyStaffingSummary';
import { cellKey } from './shift-manager-utils';
import { SelectedSlotAnalysis } from './ShiftAnalysis';
import classes from './ShiftDayView.module.css';
import type { useShiftManagerController } from './useShiftManagerController';

/** 日の画面の分析で見る範囲。月全体か、選択している日。 */
export type ShiftDayAnalysisScope = 'month' | 'day';

type Props = {
  controller: ReturnType<typeof useShiftManagerController>;
  /** 日の画面で開いている日。 */
  date: string;
  scope: ShiftDayAnalysisScope;
  onScopeChange: (scope: ShiftDayAnalysisScope) => void;
  /** 月全体の要確認日を押したときに、その日の配置へ移る。 */
  onSelectReviewDate: (date: string) => void;
};

/** 「M/D」形式の短い日付。 */
function monthDayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
}

/**
 * スマホの日の画面の分析。範囲は「月全体」と「選択日」を手動で切り替え、
 * 日の移動や候補者の分析ボタンでは変えない。人ごとの配置日数と分布は出すが、個人別の分析（#540）は含めない。
 */
export function ShiftDayAnalysis({
  controller,
  date,
  scope,
  onScopeChange,
  onSelectReviewDate,
}: Props) {
  const review = useMemo(
    () =>
      buildAssignmentReview({
        days: controller.days,
        departmentCode: controller.departmentCode,
        assignmentsByDay: controller.assignmentsByDay,
        savedAssignments: controller.detailedAssignments.saved,
        stagedAssignments: controller.detailedAssignments.staged,
        requiredByDay: controller.requiredByDay,
        compositionByDay: controller.compositionByDay,
        availabilities: controller.availabilities.data,
        context: controller.autoAssignContext.data,
        nameById: controller.nameById,
        operatingDays: controller.operatingDays,
      }),
    [
      controller.days,
      controller.departmentCode,
      controller.assignmentsByDay,
      controller.detailedAssignments,
      controller.requiredByDay,
      controller.compositionByDay,
      controller.availabilities.data,
      controller.autoAssignContext.data,
      controller.nameById,
      controller.operatingDays,
    ],
  );
  const navigationDisabled = controller.autoAssignMode || controller.isAutoAssigning;
  const month = controller.month;
  const selectedCell = { date, shiftTypeId: controller.activeShiftTypeId };
  const selectedDescription =
    controller.stagedCells.get(cellKey(date, controller.activeShiftTypeId))?.description ??
    controller.shiftByCell.get(cellKey(date, controller.activeShiftTypeId))?.description ??
    '';
  const reviewFailed =
    controller.autoAssignContext.isError ||
    controller.availabilities.isError ||
    controller.requirements.isError;

  return (
    <Stack gap="sm" aria-label="配置の分析" component="section" className={classes.analysisPanel}>
      <SegmentedControl
        fullWidth
        value={scope}
        onChange={(value) => onScopeChange(value === 'day' ? 'day' : 'month')}
        aria-label="分析する範囲"
        data={[
          { value: 'month', label: '月全体' },
          { value: 'day', label: monthDayLabel(date) },
        ]}
      />
      <Text size="xs" c="dimmed">
        {Number(month.slice(0, 4))}年{Number(month.slice(5, 7))}月 /{' '}
        {getDepartmentAppearance(controller.departmentCode).label} /{' '}
        {controller.activeShiftTypeName ?? ''}
        （未保存の編集を含む）
      </Text>
      {controller.monthly.data === undefined ? (
        <Text size="sm" c="dimmed">
          月間配置を読み込み中…
        </Text>
      ) : scope === 'month' ? (
        <Stack gap="md">
          <MonthlyStaffingSummary
            days={controller.days}
            requiredByDay={controller.requiredByDay}
            assignmentsByDay={controller.assignmentsByDay}
          />
          <MonthlyAssignmentReview
            review={review}
            ready={{
              shortage: controller.requiredByDay !== null,
              availability: controller.availabilities.data !== undefined,
              streak:
                controller.autoAssignContext.data !== undefined &&
                controller.operatingDays !== undefined,
              qualification: controller.compositionByDay !== null,
            }}
            failed={reviewFailed}
            unsetCount={controller.staffingSummary?.unsetCount ?? null}
            requirementUnset={
              controller.compositionByDay?.values().next().value?.requirementUnset ?? false
            }
            navigationDisabled={navigationDisabled}
            onSelectDate={onSelectReviewDate}
          />
          <MonthlyPlacementChart
            context={controller.autoAssignContext.data}
            shiftTypeId={controller.activeShiftTypeId}
            savedAssignments={controller.detailedAssignments.saved}
            stagedAssignments={controller.detailedAssignments.staged}
            assignmentsByDay={controller.assignmentsByDay}
            nameById={controller.nameById}
            disabled={navigationDisabled}
            showPersonList
          />
        </Stack>
      ) : (
        <Box className={classes.analysisCard}>
          <SelectedSlotAnalysis
            days={controller.days}
            navigationDisabled={navigationDisabled}
            selectedCell={selectedCell}
            review={review.find((day) => day.date === date)}
            assignmentsByDay={controller.assignmentsByDay}
            requiredByDay={controller.requiredByDay}
            compositionByDay={controller.compositionByDay}
            selectedDescription={selectedDescription}
          />
        </Box>
      )}
    </Stack>
  );
}
