import { ActionIcon, Box, Text, UnstyledButton } from '@mantine/core';
import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react';

import { WEEKDAY_LABELS } from '@/lib/date';

import { adjacentWeekDayInMonth, dayTone, weekSlotsInMonth, type DayTone } from '../shift-day-view';
import { getCalendarDayColor, shortDateLabel, weekdayIndex } from '../view-utils';
import type { DayAssignments } from './calendar-events';
import classes from './ShiftDayView.module.css';

type ShiftDayWeekProps = {
  /** 選択中の日。週はこの日を含む月曜始まりの7日間。 */
  date: string;
  /** 表示中の月。月外の日は空白にする。 */
  month: string;
  /** 日 → 必要人数。表示月のデータ。取得前は null。 */
  requiredByDay: ReadonlyMap<string, number | null> | null;
  assignmentsByDay: DayAssignments;
  /** 月次の配置データを取得済みか。未取得の日は充足を判定せず中立表示にする。 */
  assignmentsReady: boolean;
  disabled: boolean;
  onSelectDay: (date: string) => void;
};

/** 充足状況の読み上げ文。色だけに頼らず状態を伝える。 */
const TONE_LABEL: Record<DayTone, string> = {
  FILLED: '充足',
  SHORT: '不足',
  NEUTRAL: '',
};

/**
 * 日の画面で週を見渡して日を切り替える操作。
 * 表示月の中だけを移動し、週送りは曜日を維持する（月外なら最も近い月内日）。
 * 充足はミント、不足はオレンジ、月次データが未取得の日は中立で示す。
 */
export function ShiftDayWeek({
  date,
  month,
  requiredByDay,
  assignmentsByDay,
  assignmentsReady,
  disabled,
  onSelectDay,
}: ShiftDayWeekProps) {
  const previousWeek = adjacentWeekDayInMonth(date, -1, month);
  const nextWeek = adjacentWeekDayInMonth(date, 1, month);

  return (
    <Box className={classes.week} role="group" aria-label="週の日付">
      <ActionIcon
        variant="subtle"
        color="gray"
        className={classes.weekNav}
        aria-label="前の週"
        disabled={disabled || previousWeek === undefined}
        onClick={() => previousWeek && onSelectDay(previousWeek)}
      >
        <IconChevronLeft size={18} aria-hidden />
      </ActionIcon>
      {weekSlotsInMonth(date, month).map((day, column) => {
        if (day === null) return <span key={`blank-${column}`} aria-hidden />;
        const tone = dayTone(
          assignmentsReady ? requiredByDay?.get(day) : undefined,
          assignmentsReady ? assignmentsByDay.get(day)?.length : undefined,
        );
        const selected = day === date;
        const color = getCalendarDayColor(day);
        return (
          <UnstyledButton
            key={day}
            className={classes.weekDay}
            data-tone={tone}
            data-selected={selected || undefined}
            disabled={disabled}
            aria-pressed={selected}
            aria-label={`${shortDateLabel(day)}${TONE_LABEL[tone] ? `、${TONE_LABEL[tone]}` : ''}`}
            onClick={() => onSelectDay(day)}
          >
            <Text
              component="span"
              {...(selected ? {} : { c: color ?? 'dimmed' })}
              className={classes.weekDayLabel}
            >
              {WEEKDAY_LABELS[weekdayIndex(day)]}
            </Text>
            <Text
              component="span"
              fw={selected ? 700 : 600}
              {...(selected ? {} : { c: color ?? 'inherit' })}
              className={classes.weekDayNumber}
            >
              {Number(day.slice(8))}
            </Text>
            <span className={classes.weekDayBar} aria-hidden />
          </UnstyledButton>
        );
      })}
      <ActionIcon
        variant="subtle"
        color="gray"
        className={classes.weekNav}
        aria-label="次の週"
        disabled={disabled || nextWeek === undefined}
        onClick={() => nextWeek && onSelectDay(nextWeek)}
      >
        <IconChevronRight size={18} aria-hidden />
      </ActionIcon>
    </Box>
  );
}
