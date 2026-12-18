import { Group } from '@mantine/core';
import { ScheduleHeader } from '@mantine/schedule';
import dayjs from 'dayjs';

import { scheduleMaximumDate, scheduleToday } from '@/lib/schedule-date-range';

import { CalendarDisplayKey } from './CalendarDisplayKey';
import classes from './ShiftManager.module.css';

type Props = {
  month: string;
  disabled: boolean;
  onMonthChange: (date: string) => void;
};

const scheduleLabels = {
  previous: '前月',
  next: '翌月',
  today: '今日',
  selectMonth: '月を選択',
  selectYear: '年を選択',
  month: '月',
};

/** 前月・月選択・翌月の操作。ScheduleHeader の内側に置く。 */
function MonthControls({
  month,
  disabled,
  onMonthChange,
  className,
  omitCurrentYear = false,
}: Props & {
  className?: string | undefined;
  /** 当年は年を省いて「12月」と表示する。スマホの月切替向け。 */
  omitCurrentYear?: boolean;
}) {
  const date = dayjs(`${month}-01`);
  const currentYear = scheduleToday().slice(0, 4);
  const maximumMonth = scheduleMaximumDate(scheduleToday()).slice(0, 7);
  return (
    <Group gap={4} wrap="nowrap" className={className}>
      <ScheduleHeader.Previous
        disabled={disabled}
        onClick={() => onMonthChange(date.subtract(1, 'month').format('YYYY-MM-DD'))}
      />
      <ScheduleHeader.MonthYearSelect
        locale="ja"
        endYear={Number(maximumMonth.slice(0, 4))}
        getYearControlProps={(year) => ({
          disabled: date.year(year).format('YYYY-MM') > maximumMonth,
        })}
        getMonthControlProps={(nextMonth) => ({
          disabled: date.month(nextMonth).format('YYYY-MM') > maximumMonth,
        })}
        yearValue={date.year()}
        monthValue={date.month()}
        onYearChange={(year) => onMonthChange(date.year(year).format('YYYY-MM-DD'))}
        onMonthChange={(nextMonth) => onMonthChange(date.month(nextMonth).format('YYYY-MM-DD'))}
        labelFormat={(value) =>
          omitCurrentYear && value.slice(0, 4) === currentYear
            ? `${Number(value.slice(5, 7))}月`
            : `${value.slice(0, 4)}年${Number(value.slice(5, 7))}月`
        }
        monthsListFormat={(value) => `${Number(value.slice(5, 7))}月`}
        disabled={disabled}
        miw={0}
        {...(omitCurrentYear ? { miw: 44 } : { w: { base: 92, sm: 140 } })}
      />
      <ScheduleHeader.Next
        disabled={disabled || month >= maximumMonth}
        onClick={() => onMonthChange(date.add(1, 'month').format('YYYY-MM-DD'))}
      />
    </Group>
  );
}

/**
 * モバイルで部門・勤務種別と同じ行に置く月切替。
 * 48em 以上では非表示にし、月移動はカレンダー側のヘッダーが担う。
 */
export function ShiftMonthNavigator(props: Props) {
  return (
    <ScheduleHeader className={classes.managerMonth} labels={scheduleLabels}>
      <MonthControls {...props} omitCurrentYear />
    </ScheduleHeader>
  );
}

/** 月移動と今日・表示の見方を同じ行に配置し、補助操作を右端に固定する。モバイルの月移動は上部の行に移る。 */
export function ShiftCalendarHeader({ month, disabled, onMonthChange }: Props) {
  return (
    <ScheduleHeader className={classes.calendarHeader} labels={scheduleLabels}>
      <MonthControls
        month={month}
        disabled={disabled}
        onMonthChange={onMonthChange}
        className={classes.calendarMonthNav}
      />
      <ScheduleHeader.Today
        className={classes.todayButton}
        disabled={disabled}
        px={6}
        onClick={() => onMonthChange(scheduleToday())}
      />
      <Group ml="auto" wrap="nowrap" className={classes.displayKey}>
        <CalendarDisplayKey />
      </Group>
    </ScheduleHeader>
  );
}
