import { useId } from 'react';

import { Box, Text, UnstyledButton, VisuallyHidden } from '@mantine/core';
import {
  IconAlertTriangleFilled,
  IconChevronRight,
  IconCircle,
  IconCircleFilled,
  IconMessage,
} from '@tabler/icons-react';

import type { Availability } from '@/features/availabilities/schema';

import { describeStaffing } from '../staffing';
import { getCalendarDayColor, shortDateLabel } from '../view-utils';
import { AssignedAvailabilityIcon } from './AssignedAvailabilityIcon';
import type { DayAssignments, HeaderEventPayload } from './calendar-events';
import { weekdayLabel } from './shift-manager-utils';
import classes from './ShiftManager.module.css';
import { staffingRate } from './staffing-appearance';

type ShiftDateListProps = {
  days: string[];
  assignmentsByDay: DayAssignments;
  availabilityByPersonDay: ReadonlyMap<string, Availability> | undefined;
  availabilityFailed: boolean;
  /** 日付ボタンの title に使う、担当者ごとの勤務申告の説明文。 */
  describeDayAvailability: (date: string) => string;
  headersByDay: ReadonlyMap<string, HeaderEventPayload>;
  requirementsReady: boolean;
  requiredByDay: ReadonlyMap<string, number | null> | null;
  selectedDate: string | null;
  focusedInstructorId: string | null;
  myInstructorId: string | null;
  autoAssignMode: boolean;
  autoAssignDates: ReadonlySet<string>;
  autoAssignResultDates: ReadonlySet<string> | undefined;
  isDateDisabled: (date: string) => boolean;
  onSelectDate: (date: string) => void;
};

/** 充足状況（色分け用）。必要人数が未設定・読み込み中の日は null とする。 */
type CountTone = 'SHORT' | 'FILLED' | 'OVER' | 'NONE';

/** 配置数と必要人数から、人数表示の色分けを決める。必要人数0で配置なしは色を付けない。 */
function countTone(required: number, assigned: number): CountTone {
  if (assigned > required) return 'OVER';
  if (required === 0) return 'NONE';
  return assigned < required ? 'SHORT' : 'FILLED';
}

/** モバイルの月間配置を、一日一行（日付・配置者・充足数・状態）で見渡せるよう日付順に表示する。 */
export function ShiftDateList({
  days,
  assignmentsByDay,
  availabilityByPersonDay,
  availabilityFailed,
  describeDayAvailability,
  headersByDay,
  requirementsReady,
  requiredByDay,
  selectedDate,
  focusedInstructorId,
  myInstructorId,
  autoAssignMode,
  autoAssignDates,
  autoAssignResultDates,
  isDateDisabled,
  onSelectDate,
}: ShiftDateListProps) {
  const descriptionId = useId();

  return (
    <Box className={classes.dateList} role="group" aria-label="月の配置日付リスト">
      {days.map((date) => {
        const assigned = assignmentsByDay.get(date) ?? [];
        const header = headersByDay.get(date);
        const required = requiredByDay?.get(date) ?? null;
        const rate = staffingRate(required, assigned.length);
        const selected = autoAssignMode ? autoAssignDates.has(date) : selectedDate === date;
        const focused = assigned.some((person) => person.id === focusedInstructorId);
        const dayColor = getCalendarDayColor(date);
        const published = header?.status === 'PUBLISHED';
        const hasStatus = header?.status !== undefined;
        // 資格構成の警告は、不足とは別に表示する（不足の日は人数の色で足りる）
        const compositionWarning =
          header?.staffing?.icon === 'warning' && header.staffing.status !== 'SHORT';
        const tone = required === null ? null : countTone(required, assigned.length);
        const countText = required === null ? '—' : `${assigned.length}/${required}`;
        const staffingDescription =
          required !== null
            ? describeStaffing(required, assigned.length)
            : requirementsReady
              ? '必要人数未設定'
              : '必要人数を読み込み中';
        const summary = [
          assigned.length === 0
            ? '未配置'
            : `配置：${assigned.map((person) => person.name).join('、')}`,
          staffingDescription,
          rate !== null ? `充足率${Math.round(rate)}%` : null,
          compositionWarning ? '資格構成の確認が必要' : null,
          hasStatus ? (published ? '公開済み' : '下書き') : null,
          header?.staged ? '未保存の変更あり' : null,
          header?.description ? `備考：${header.description}` : null,
        ]
          .filter((part) => part !== null)
          .join('。');

        return (
          <UnstyledButton
            key={date}
            className={classes.dateListDay}
            data-shift-list-date={date}
            title={describeDayAvailability(date)}
            data-published={published || undefined}
            data-staffing-tone={tone ?? undefined}
            data-selected={(!autoAssignMode && selected) || undefined}
            data-auto-assign={autoAssignMode || undefined}
            data-auto-assign-result={autoAssignResultDates?.has(date) || undefined}
            data-auto-assign-selected={(autoAssignMode && selected) || undefined}
            data-focused-instructor={focused || undefined}
            disabled={isDateDisabled(date)}
            aria-label={`${shortDateLabel(date)}${autoAssignMode ? 'を自動配置の対象として切り替え' : 'の割り当てを編集'}`}
            aria-describedby={`${descriptionId}-${date}`}
            aria-pressed={selected}
            onClick={() => onSelectDate(date)}
          >
            <Text
              component="span"
              c={dayColor ? `${dayColor}.7` : 'inherit'}
              className={classes.dateListDate}
            >
              <span className={classes.dateListNumber}>
                {Number(date.slice(5, 7))}/{Number(date.slice(8, 10))}
              </span>
              <span className={classes.dateListWeekday}>{weekdayLabel(date)}</span>
              {header?.staged && <span className={classes.dateListStagedDot} aria-hidden />}
            </Text>
            <Box component="span" className={classes.dateListNames}>
              {assigned.length === 0 ? (
                <Text component="span" size="sm" c="dimmed">
                  未配置
                </Text>
              ) : (
                assigned.map((person) => (
                  <Text
                    key={person.id}
                    component="span"
                    size="sm"
                    fw={person.id === myInstructorId ? 600 : 400}
                    className={classes.dateListName}
                    data-focused={person.id === focusedInstructorId || undefined}
                    data-dimmed={
                      (focusedInstructorId !== null && person.id !== focusedInstructorId) ||
                      undefined
                    }
                  >
                    <span className={classes.dateListNameText}>{person.name}</span>
                    <AssignedAvailabilityIcon
                      availability={availabilityByPersonDay?.get(`${person.id}:${date}`)}
                      ready={availabilityByPersonDay !== undefined}
                      failed={availabilityFailed}
                    />
                  </Text>
                ))
              )}
            </Box>
            <Box component="span" className={classes.dateListCount} data-tone={tone ?? undefined}>
              {compositionWarning && (
                <IconAlertTriangleFilled
                  size={11}
                  className={classes.dateListWarning}
                  aria-hidden
                />
              )}
              <span>{countText}</span>
            </Box>
            <Box component="span" className={classes.dateListMarks} aria-hidden>
              {hasStatus &&
                (published ? (
                  <IconCircleFilled size={11} className={classes.dateListPublished} />
                ) : (
                  <IconCircle size={11} stroke={2.5} className={classes.dateListDraft} />
                ))}
            </Box>
            <Box component="span" className={classes.dateListMarks} aria-hidden>
              {header?.description && <IconMessage size={14} stroke={1.75} />}
            </Box>
            <Box component="span" className={classes.dateListChevron} aria-hidden>
              {!autoAssignMode && <IconChevronRight size={18} />}
            </Box>
            <VisuallyHidden id={`${descriptionId}-${date}`}>{summary}</VisuallyHidden>
          </UnstyledButton>
        );
      })}
    </Box>
  );
}
