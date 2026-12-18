import { Box, Text } from '@mantine/core';

import type { DayAssignments } from './calendar-events';
import { monthlyStaffingTiles } from './monthly-staffing-data';
import classes from './ShiftDayView.module.css';

type Props = {
  days: string[];
  requiredByDay: ReadonlyMap<string, number | null> | null;
  assignmentsByDay: DayAssignments;
};

/** スマホの月分析で、当月の充足・不足・未設定の日数を3つの数値タイルで見渡す。 */
export function MonthlyStaffingTiles({ days, requiredByDay, assignmentsByDay }: Props) {
  if (requiredByDay === null)
    return (
      <Text size="sm" c="dimmed">
        必要人数を読み込み中…
      </Text>
    );
  const tiles = monthlyStaffingTiles(
    days.map((date) => ({
      required: requiredByDay.get(date) ?? null,
      assigned: assignmentsByDay.get(date)?.length ?? 0,
    })),
  );
  const items = [
    { key: 'filled', label: '充足', count: tiles.filled, note: `${tiles.total}日中` },
    {
      key: 'short',
      label: '不足',
      count: tiles.short,
      note: tiles.short > 0 ? `あと${tiles.shortfallHeadcount}名` : '—',
    },
    { key: 'unset', label: '未設定', count: tiles.unset, note: '必要人数' },
  ];
  return (
    <Box className={classes.staffingTiles} role="group" aria-label="当月の充足状況">
      {items.map((item) => (
        <Box key={item.key} className={classes.staffingTile} data-kind={item.key}>
          <Text component="span" className={classes.staffingTileLabel}>
            {item.label}
          </Text>
          <Text component="span" className={classes.staffingTileCount}>
            {item.count}
            <span>日</span>
          </Text>
          <Text component="span" className={classes.staffingTileNote}>
            {item.note}
          </Text>
        </Box>
      ))}
    </Box>
  );
}
