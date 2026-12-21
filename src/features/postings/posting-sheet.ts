/**
 * 掲示用シフト表の行生成（公開済みシフト + 作成日 → 部門1つ分の紙面データ）。
 * DB に依存しない純粋関数として、掲載する期間・月・日付行を組み立てる。
 */

import type { DepartmentCode } from '@/features/departments/schema';
import type { PublishedShift } from '@/features/shifts/api';
import { printableDateLabel } from '@/features/shifts/printable-table';
import { getCalendarDayColor, weekdayIndex } from '@/features/shifts/view-utils';
import { seasonRangeForDate } from '@/features/shifts/workload';
import { addDays } from '@/lib/date';

/** 日付行に載せる勤務枠1件 */
export type PostingGroup = {
  shiftTypeName: string;
  instructorNames: string[];
};

/** 紙面の日付行1つ分 */
export type PostingRow = {
  /** 勤務日（YYYY-MM-DD） */
  date: string;
  /** 曜日・祝日を文字で示す日付表記 */
  dateLabel: string;
  /** 日付欄の色分け（日曜・祝日=red、土曜=blue、平日は undefined） */
  dayColor: 'red' | 'blue' | undefined;
  /** 作成日より前の日か */
  isPast: boolean;
  /** 週の区切り（月曜）か */
  isWeekStart: boolean;
  /** 担当者のいる勤務枠。空配列は手書き用の空欄 */
  groups: PostingGroup[];
};

/** 月1つ分の日付行 */
export type PostingMonth = {
  /** 対象月（YYYY-MM） */
  month: string;
  rows: PostingRow[];
};

/** 部門1つ分の紙面データ */
export type PostingSheet = {
  departmentCode: DepartmentCode;
  /** シーズン開始年（西暦） */
  seasonStartYear: number;
  /** 作成日（JST の YYYY-MM-DD） */
  createdDate: string;
  /** 公開済みの割当がある初日（YYYY-MM-DD） */
  firstDate: string;
  /** 公開済みの割当がある最終日（YYYY-MM-DD） */
  lastDate: string;
  months: PostingMonth[];
};

/**
 * 公開済みシフトから部門1つ分の紙面データを組み立てる。
 * 作成日を含むシーズン内で、その部門に割当がある初日から最終日までの全日付を載せる。
 * 種別と担当者は入力の並び順のまま使う。
 *
 * @param params - 部門、作成日（JST の YYYY-MM-DD）、公開済みの勤務枠
 * @returns 紙面データ。対象の割当が0件なら null
 */
export function buildPostingSheet({
  departmentCode,
  createdDate,
  shifts,
}: {
  departmentCode: DepartmentCode;
  createdDate: string;
  shifts: PublishedShift[];
}): PostingSheet | null {
  const season = seasonRangeForDate(createdDate);
  const groupsByDate = new Map<string, PostingGroup[]>();
  for (const shift of shifts) {
    if (
      shift.department.code !== departmentCode ||
      shift.date < season.from ||
      shift.date > season.to ||
      shift.assignedInstructors.length === 0
    ) {
      continue;
    }
    const groups = groupsByDate.get(shift.date) ?? [];
    groups.push({
      shiftTypeName: shift.shiftType.name,
      instructorNames: shift.assignedInstructors.map((instructor) => instructor.displayName),
    });
    groupsByDate.set(shift.date, groups);
  }

  const assignedDates = [...groupsByDate.keys()].sort();
  const firstDate = assignedDates[0];
  const lastDate = assignedDates.at(-1);
  if (firstDate === undefined || lastDate === undefined) {
    return null;
  }

  const months: PostingMonth[] = [];
  for (let date = firstDate; date <= lastDate; date = addDays(date, 1)) {
    const month = date.slice(0, 7);
    let current = months.at(-1);
    if (current?.month !== month) {
      current = { month, rows: [] };
      months.push(current);
    }
    current.rows.push({
      date,
      dateLabel: printableDateLabel(date),
      dayColor: getCalendarDayColor(date),
      isPast: date < createdDate,
      isWeekStart: weekdayIndex(date) === 1,
      groups: groupsByDate.get(date) ?? [],
    });
  }

  return {
    departmentCode,
    seasonStartYear: Number(season.from.slice(0, 4)),
    createdDate,
    firstDate,
    lastDate,
    months,
  };
}
