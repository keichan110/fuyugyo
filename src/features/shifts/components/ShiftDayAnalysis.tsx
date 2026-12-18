import { useMemo } from 'react';

import { SegmentedControl, Stack, Text } from '@mantine/core';

import { getDepartmentAppearance } from '@/features/departments/appearance';

import { composeInstructorMonthWork } from '../workload';
import { buildAssignmentReview } from './assignment-review';
import { monthWorkOrdinal } from './monthly-placement-data';
import { MonthlyAssignmentReview } from './MonthlyAssignmentReview';
import { MonthlyPlacementChart } from './MonthlyPlacementChart';
import { MonthlyStaffingTiles } from './MonthlyStaffingTiles';
import { cellKey } from './shift-manager-utils';
import { ShiftDayPersonAnalysis, type AnalysisPerson } from './ShiftDayPersonAnalysis';
import { ShiftDaySlotSummary } from './ShiftDaySlotSummary';
import classes from './ShiftDayView.module.css';
import type { useShiftManagerController } from './useShiftManagerController';

/** 日の画面の分析で見る範囲。月全体か、選択している日か、人。 */
export type ShiftDayAnalysisScope = 'month' | 'day' | 'person';

type Props = {
  controller: ReturnType<typeof useShiftManagerController>;
  /** 日の画面で開いている日。 */
  date: string;
  scope: ShiftDayAnalysisScope;
  onScopeChange: (scope: ShiftDayAnalysisScope) => void;
  /** 分析する人。未選択は null。 */
  person: AnalysisPerson | null;
  /** 人の行から分析を開く、または分析する人を切り替える。 */
  onSelectPerson: (person: AnalysisPerson) => void;
  /** 人別分析で配置・解除を未保存の変更にしたあと、配置タブへ戻る。 */
  onPersonStaged: () => void;
  /** 月全体の要確認日を押したときに、その日の配置へ移る。 */
  onSelectReviewDate: (date: string) => void;
};

/** 「M/D」形式の短い日付。 */
function monthDayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
}

/**
 * スマホの日の画面の分析。範囲は「月全体」「選択日」「人」を切り替え、日の移動では変えない。
 * 「人」は候補者の分析アイコン、配置済みの行、月全体の人ごとの配置日数からも開ける。
 */
export function ShiftDayAnalysis({
  controller,
  date,
  scope,
  onScopeChange,
  person,
  onSelectPerson,
  onPersonStaged,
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
  const assigned = controller.assignmentsByDay.get(date) ?? [];
  // 「今月 N日目」は、当月の保存済み（全部門）と未保存の編集から同日を1日と数えて求める。月次データの取得前は出さない
  const workOrdinalById = useMemo(() => {
    if (controller.monthly.data === undefined || !date.startsWith(controller.month)) return null;
    const ordinals = new Map<string, number>();
    for (const person of controller.assignmentsByDay.get(date) ?? []) {
      const workDates = composeInstructorMonthWork(
        controller.detailedAssignments.saved,
        controller.detailedAssignments.staged,
        person.id,
      ).keys();
      const ordinal = monthWorkOrdinal(workDates, date);
      if (ordinal !== null) ordinals.set(person.id, ordinal);
    }
    return ordinals;
  }, [
    controller.monthly.data,
    controller.month,
    controller.assignmentsByDay,
    controller.detailedAssignments,
    date,
  ]);
  // 人数不足の行に添える「配置/必要」
  const staffingRatioByDate = useMemo(() => {
    const ratios = new Map<string, string>();
    for (const day of controller.days) {
      const required = controller.requiredByDay?.get(day);
      if (required != null) {
        ratios.set(day, `${controller.assignmentsByDay.get(day)?.length ?? 0}/${required}`);
      }
    }
    return ratios;
  }, [controller.days, controller.requiredByDay, controller.assignmentsByDay]);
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
        onChange={(value) =>
          onScopeChange(value === 'day' ? 'day' : value === 'person' ? 'person' : 'month')
        }
        aria-label="分析する範囲"
        data={[
          { value: 'month', label: '月全体' },
          { value: 'day', label: monthDayLabel(date) },
          { value: 'person', label: '人' },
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
          <MonthlyStaffingTiles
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
            compact
            staffingRatioByDate={staffingRatioByDate}
          />
          <MonthlyPlacementChart
            context={controller.autoAssignContext.data}
            shiftTypeId={controller.activeShiftTypeId}
            savedAssignments={controller.detailedAssignments.saved}
            stagedAssignments={controller.detailedAssignments.staged}
            assignmentsByDay={controller.assignmentsByDay}
            nameById={controller.nameById}
            disabled={navigationDisabled}
            onSelectInstructor={onSelectPerson}
            showPersonList
          />
        </Stack>
      ) : scope === 'person' ? (
        <ShiftDayPersonAnalysis
          controller={controller}
          date={date}
          person={person}
          onPersonChange={onSelectPerson}
          onStaged={onPersonStaged}
        />
      ) : (
        <ShiftDaySlotSummary
          review={review.find((day) => day.date === date)}
          assigned={assigned}
          required={controller.requiredByDay?.get(date) ?? null}
          requirementsReady={controller.requiredByDay !== null}
          composition={controller.compositionByDay?.get(date)}
          workOrdinalById={workOrdinalById}
          description={selectedDescription}
          onSelectPerson={onSelectPerson}
          navigationDisabled={navigationDisabled}
        />
      )}
    </Stack>
  );
}
