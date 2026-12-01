import { Box, VisuallyHidden } from '@mantine/core';

import { shortDateLabel, weekdayIndex } from '@/features/shifts/view-utils';

import classes from './UnansweredDaysGrid.module.css';

type UnansweredDaysGridProps = {
  /** 対象月の全日付（YYYY-MM-DD・昇順） */
  days: string[];
  /** 未入力の日付（YYYY-MM-DD） */
  unansweredDates: string[];
};

/**
 * 月内の未入力日を、シフト管理のカレンダーと同じ月曜始まりの7列で示す小さなグリッド。
 * 色だけに頼らないよう、日付は読み上げ用のテキストでも提供する。
 * @param days - 対象月の全日付
 * @param unansweredDates - 強調する未入力の日付
 */
export function UnansweredDaysGrid({ days, unansweredDates }: UnansweredDaysGridProps) {
  const unanswered = new Set(unansweredDates);
  const [firstDay] = days;
  // 月曜を1列目にするため、1日の曜日（0=日）から先頭の空き列数を求める
  const leadingBlanks = firstDay ? (weekdayIndex(firstDay) + 6) % 7 : 0;

  return (
    <>
      <Box className={classes.grid} aria-hidden>
        {days.map((date, index) => (
          <span
            key={date}
            className={classes.day}
            data-unanswered={unanswered.has(date) || undefined}
            style={index === 0 ? { gridColumnStart: leadingBlanks + 1 } : undefined}
          />
        ))}
      </Box>
      <VisuallyHidden>
        {unansweredDates.length > 0
          ? `未入力の日: ${unansweredDates.map(shortDateLabel).join('、')}`
          : '未入力の日なし'}
      </VisuallyHidden>
    </>
  );
}
