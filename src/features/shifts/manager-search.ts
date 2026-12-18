import { departmentCodeSchema, type DepartmentCode } from '@/features/departments/schema';
import { isValidCalendarDate } from '@/lib/date';

/**
 * シフト管理で選択した部門と、スマホで開く日の画面の対象日。
 * 未選択・不正な部門は入口画面として扱い、日付は部門が選択済みのときだけ有効にする。
 * `analysis` は、候補者の分析アイコンから人別分析を開いたときだけ付く履歴の目印。
 * ブラウザーの戻る操作で、同じ日の配置へ戻すために使う。日付が有効なときだけ有効にする。
 */
export type ShiftManagerSearch = {
  department?: DepartmentCode;
  date?: string;
  analysis?: 'person';
};

/** YYYY-MM-DD 形式（実在日かどうかは {@link isValidCalendarDate} で別に確かめる）。 */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** URL の部門と日付だけを検証し、明示的に選ばれた有効な部門と実在する日付を復元する。 */
export function parseShiftManagerSearch(search: Record<string, unknown>): ShiftManagerSearch {
  const department = departmentCodeSchema.safeParse(search.department);
  if (!department.success) return {};
  const date = search.date;
  if (typeof date === 'string' && DATE_PATTERN.test(date) && isValidCalendarDate(date)) {
    return search.analysis === 'person'
      ? { department: department.data, date, analysis: 'person' }
      : { department: department.data, date };
  }
  return { department: department.data };
}
