import { useMemo } from 'react';

import { Box, Select, Stack, Text } from '@mantine/core';

import { AppButton } from '@/components/AppButton';
import { useCertifications } from '@/features/certifications/queries';
import { availabilityDisplay } from '@/features/shifts/components/availability-display';

import { useInstructorWorkload } from '../queries';
import { composeInstructorMonthWork, summarizeInstructorWorkload } from '../workload';
import { candidatePeople, sortPeopleByName } from './candidate-people';
import {
  buildPersonCalendar,
  personAssignmentAction,
  type PersonCalendarDay,
} from './person-analysis';
import { cellKey, isPublishedCell } from './shift-manager-utils';
import { WorkloadMetrics } from './ShiftAnalysis';
import classes from './ShiftDayView.module.css';
import type { useShiftManagerController } from './useShiftManagerController';

/** 分析する人。 */
export type AnalysisPerson = { id: string; name: string };

type Props = {
  controller: ReturnType<typeof useShiftManagerController>;
  /** 日の画面で開いている日。勤務希望・連勤の基準日と、配置・解除の対象日になる。 */
  date: string;
  person: AnalysisPerson | null;
  onPersonChange: (person: AnalysisPerson) => void;
  /** 配置・解除を未保存の変更として反映したあと、配置タブへ戻る。 */
  onStaged: () => void;
};

/** 「M/D」形式の短い日付。 */
function monthDayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
}

/** カレンダーの曜日見出し（月曜始まり）。 */
const WEEKDAY_HEADERS = ['月', '火', '水', '木', '金', '土', '日'] as const;

/**
 * スマホの日の画面で、候補者1人の資格・勤務希望・勤務量・月間の勤務状況を確認し、
 * 表示中の枠へ配置・解除する。数字とカレンダーは未保存の編集を含む現在案で出す。
 */
export function ShiftDayPersonAnalysis({
  controller,
  date,
  person,
  onPersonChange,
  onStaged,
}: Props) {
  const people = useMemo(
    () =>
      candidatePeople({
        context: controller.autoAssignContext.data,
        shiftTypeId: controller.activeShiftTypeId,
        assignmentsByDay: controller.assignmentsByDay,
        nameById: controller.nameById,
      }),
    [
      controller.autoAssignContext.data,
      controller.activeShiftTypeId,
      controller.assignmentsByDay,
      controller.nameById,
    ],
  );
  const options = useMemo(() => {
    const merged = new Map(people);
    // 候補外になった人を選択中のまま分析できるよう、選択肢に残す
    if (person && !merged.has(person.id)) merged.set(person.id, person.name);
    return sortPeopleByName(merged).map(([value, label]) => ({ value, label }));
  }, [people, person]);

  return (
    <Stack gap="sm">
      <Select
        label="分析する人"
        placeholder="人を選択"
        searchable
        nothingFoundMessage="該当する人がいません"
        data={options}
        value={person?.id ?? null}
        allowDeselect={false}
        disabled={controller.autoAssignMode || controller.isAutoAssigning}
        onChange={(id) => {
          if (!id || id === person?.id) return;
          const name = options.find((option) => option.value === id)?.label;
          if (name) onPersonChange({ id, name });
        }}
      />
      {person === null ? (
        <Text size="sm" c="dimmed">
          分析する人を選ぶと、資格・勤務希望・勤務状況を確認して配置できます。
        </Text>
      ) : (
        <SelectedPersonAnalysis
          key={person.id}
          controller={controller}
          date={date}
          person={person}
          onStaged={onStaged}
        />
      )}
    </Stack>
  );
}

/** 選択した人の資格・勤務希望・勤務量・月間カレンダー・配置操作。 */
function SelectedPersonAnalysis({
  controller,
  date,
  person,
  onStaged,
}: {
  controller: Props['controller'];
  date: string;
  person: AnalysisPerson;
  onStaged: () => void;
}) {
  const month = controller.month;
  const certifications = useCertifications();
  const workload = useInstructorWorkload(person.id, month);
  const monthWork = useMemo(
    () =>
      composeInstructorMonthWork(
        controller.detailedAssignments.saved,
        controller.detailedAssignments.staged,
        person.id,
      ),
    [controller.detailedAssignments, person.id],
  );
  // 連勤・連続勤務は表示中の日を基準にする。表示月の外の日は基準にしない
  const baseDate = date.startsWith(month) ? date : null;
  const summary = useMemo(
    () =>
      workload.data
        ? summarizeInstructorWorkload({
            monthWork,
            workDatesOutsideMonth: workload.data.workDatesOutsideMonth,
            season: workload.data.seasonRange,
            selectedDate: baseDate,
          })
        : null,
    [workload.data, monthWork, baseDate],
  );

  const availabilities = controller.availabilities.data;
  const calendar = useMemo(
    () =>
      buildPersonCalendar({
        days: controller.days,
        monthWork,
        availabilities: availabilities ?? [],
        instructorId: person.id,
        selectedDate: date,
      }),
    [controller.days, monthWork, availabilities, person.id, date],
  );

  const certificationNames = useMemo(() => {
    const shortNameById = new Map(
      (certifications.data ?? []).map((certification) => [
        certification.id,
        certification.shortName,
      ]),
    );
    const instructor = controller.autoAssignContext.data?.instructors.find(
      (item) => item.id === person.id,
    );
    return (instructor?.certificationIds ?? []).flatMap((id) => shortNameById.get(id) ?? []);
  }, [certifications.data, controller.autoAssignContext.data, person.id]);
  const qualificationReady =
    controller.autoAssignContext.data !== undefined && certifications.data !== undefined;
  const qualificationFailed = controller.autoAssignContext.isError || certifications.isError;

  const dayAvailability = availabilities?.find(
    (item) => item.instructorId === person.id && item.date === date,
  );
  const availabilityText = availabilityDisplay(
    dayAvailability,
    availabilities !== undefined,
    controller.availabilities.isError,
  ).label;

  const key = cellKey(date, controller.activeShiftTypeId);
  const assignedIds = (controller.assignmentsByDay.get(date) ?? []).map((item) => item.id);
  const assignedInSlot = assignedIds.includes(person.id);
  // 公開済みの枠・同日の競合・勤務不可は候補者の選択と同じ規則で止める。競合は選択日が揃うまで判定できない
  const ready = controller.selectedCell?.date === date;
  const action = personAssignmentAction({
    assignedInSlot,
    published: isPublishedCell(controller.shiftByCell, key),
    conflictLabel: controller.conflictLabelById.get(person.id),
    unavailable: dayAvailability?.type === 'UNAVAILABLE',
    busy: controller.autoAssignMode || controller.isAutoAssigning,
  });
  const disabledReason =
    action.disabledReason ?? (ready ? null : '配置の準備中です。しばらくお待ちください。');

  const stageAction = () => {
    const description =
      controller.stagedCells.get(key)?.description ??
      controller.shiftByCell.get(key)?.description ??
      '';
    const instructorIds = assignedInSlot
      ? assignedIds.filter((id) => id !== person.id)
      : [...assignedIds, person.id];
    if (!assignedInSlot) controller.registerInstructorNames([person]);
    controller.stageCell(key, { instructorIds, description });
    onStaged();
  };

  return (
    <Stack gap="sm">
      <Text size="sm">
        {qualificationFailed
          ? '資格を取得できませんでした'
          : !qualificationReady
            ? '資格を読み込み中…'
            : certificationNames.length > 0
              ? certificationNames.join('・')
              : '資格なし'}
        {' ・ '}
        {monthDayLabel(date)} {availabilityText}
      </Text>
      {workload.isError ? (
        <Text size="sm" c="red">
          勤務日の取得に失敗しました。月外の勤務を含む数値を表示できません。
        </Text>
      ) : summary && workload.data ? (
        <WorkloadMetrics summary={summary} seasonRange={workload.data.seasonRange} month={month} />
      ) : (
        <Text size="sm" c="dimmed">
          勤務日を読み込み中…
        </Text>
      )}
      <Box className={classes.slotCard}>
        <Text className={classes.slotCardTitle}>{Number(month.slice(5, 7))}月の勤務状況</Text>
        <PersonCalendar days={calendar} />
        <Text size="xs" c="dimmed" mt={6}>
          ● 配置済み（全部門・全種別、未保存を含む） ○ 勤務可 □ 表示中の日
        </Text>
      </Box>
      <AppButton
        intent="primary"
        fullWidth
        disabled={disabledReason !== null}
        onClick={stageAction}
      >
        {action.kind === 'assign'
          ? `${person.name}を${monthDayLabel(date)}に配置する`
          : `${person.name}を${monthDayLabel(date)}の配置から外す`}
      </AppButton>
      {disabledReason !== null && (
        <Text size="xs" c="dimmed" role="status">
          {disabledReason}
        </Text>
      )}
    </Stack>
  );
}

/** 月間カレンダー。月曜始まりで、配置済み・勤務可・表示中の日が重なっても読み分けられるようにする。 */
function PersonCalendar({ days }: { days: readonly PersonCalendarDay[] }) {
  const first = days[0];
  // 月初の曜日に合わせて、直前の空きマスを数える（月曜始まり）
  const leading = first ? (new Date(`${first.date}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;
  return (
    <Box className={classes.personCalendar} role="group" aria-label="月の勤務状況">
      {WEEKDAY_HEADERS.map((label) => (
        <span key={label} className={classes.personCalendarHead} aria-hidden>
          {label}
        </span>
      ))}
      {Array.from({ length: leading }, (_, index) => (
        <span key={`blank-${index}`} aria-hidden />
      ))}
      {days.map((day) => (
        <span
          key={day.date}
          className={classes.personCalendarDay}
          data-selected={day.selected || undefined}
          data-assigned={day.assigned || undefined}
          data-available={day.available || undefined}
          aria-current={day.selected ? 'date' : undefined}
          aria-label={`${monthDayLabel(day.date)}${day.assigned ? '、配置済み' : ''}${day.available ? '、勤務可' : ''}${day.selected ? '、表示中の日' : ''}`}
        >
          <span className={classes.personCalendarNumber}>{day.dayOfMonth}</span>
          <span className={classes.personCalendarMarks} aria-hidden>
            {day.assigned ? '●' : ''}
            {day.available ? '○' : ''}
          </span>
        </span>
      ))}
    </Box>
  );
}
