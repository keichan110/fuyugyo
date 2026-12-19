import type { DepartmentCode } from '@/features/departments/schema';
import { addDays } from '@/lib/date';
import { scheduleMaximumDate, scheduleToday } from '@/lib/schedule-date-range';

import { parseShiftManagerSearch, type ShiftManagerSearch } from './manager-search';
import { toMonth, weekdayIndex } from './view-utils';

/** スマホ（48em 未満）だけで日の画面を使うためのメディアクエリ。CSS の `width < 48em` と揃える。 */
export const SHIFT_DAY_VIEWPORT_QUERY = '(width < 48em)';

/** シフト管理の画面パス。 */
const SHIFT_MANAGE_PATH = '/shifts/manage';

/** 入力上限（翌年同月末）の月以前で、シフトを扱える日か。 */
export function isDayInSchedule(date: string, today: string = scheduleToday()): boolean {
  return toMonth(date) <= toMonth(scheduleMaximumDate(today));
}

/**
 * URL の search から、日の画面で開く日を決める。
 * 部門が未選択、または扱える期間を超える日は日の画面の対象にしない。
 */
export function resolveShiftDayDate(
  search: ShiftManagerSearch,
  today: string = scheduleToday(),
): string | undefined {
  if (!search.department || !search.date) return undefined;
  return isDayInSchedule(search.date, today) ? search.date : undefined;
}

/** 現在地がシフト管理の日の画面（日付つき）を指すか。アプリ枠を隠す判定に使う。 */
export function isShiftDayLocation(pathname: string, search: Record<string, unknown>): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  return (
    normalized === SHIFT_MANAGE_PATH &&
    resolveShiftDayDate(parseShiftManagerSearch(search)) !== undefined
  );
}

/**
 * 現在地がシフト管理の一覧（部門を選択済みで、日の画面は開いていない）なら、その部門を返す。
 * スマホのアプリヘッダーにロゴと並べて部門名を出す判定に使う。
 */
export function shiftListDepartment(
  pathname: string,
  search: Record<string, unknown>,
): DepartmentCode | undefined {
  const normalized = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  if (normalized !== SHIFT_MANAGE_PATH) return undefined;
  const parsed = parseShiftManagerSearch(search);
  return resolveShiftDayDate(parsed) === undefined ? parsed.department : undefined;
}

/**
 * 2つの現在地が、同じ部門のシフト管理（日の画面と一覧の行き来を含む）かどうか。
 * 同じ作業の中での移動では、未保存の変更を破棄しないため確認を出さない。
 */
export function isSameShiftManagerWorkspace(
  current: { pathname: string; search: unknown },
  next: { pathname: string; search: unknown },
): boolean {
  const departmentOf = (location: { pathname: string; search: unknown }) => {
    const pathname =
      location.pathname.length > 1 ? location.pathname.replace(/\/$/, '') : location.pathname;
    if (pathname !== SHIFT_MANAGE_PATH) return undefined;
    if (typeof location.search !== 'object' || location.search === null) return undefined;
    return parseShiftManagerSearch(Object.fromEntries(Object.entries(location.search))).department;
  };
  const currentDepartment = departmentOf(current);
  return currentDepartment !== undefined && currentDepartment === departmentOf(next);
}

/**
 * 同じ部門のシフト管理内で、移動先が表示月と別の月の日を指すなら、その日を返す。
 * 月の切り替えは未保存の変更を破棄するため、移動を確定する前に確認する対象になる。
 */
export function otherMonthShiftDay(
  current: { pathname: string; search: unknown },
  next: { pathname: string; search: unknown },
  month: string,
  today: string = scheduleToday(),
): string | undefined {
  if (!isSameShiftManagerWorkspace(current, next)) return undefined;
  if (typeof next.search !== 'object' || next.search === null) return undefined;
  const search = parseShiftManagerSearch(Object.fromEntries(Object.entries(next.search)));
  const date = resolveShiftDayDate(search, today);
  return date !== undefined && toMonth(date) !== month ? date : undefined;
}

/** 指定日を含む月曜始まりの7日間を返す。 */
export function weekDatesOf(date: string): string[] {
  const offsetFromMonday = (weekdayIndex(date) + 6) % 7;
  const monday = addDays(date, -offsetFromMonday);
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/** 週送り。曜日を維持するため、前後の週の同じ曜日（±7日）を返す。 */
export function shiftWeek(date: string, direction: -1 | 1): string {
  return addDays(date, direction * 7);
}

/** その日が表示月の中にあり、入力上限を超えていないか。 */
function isSelectableInMonth(date: string, month: string, today: string): boolean {
  return toMonth(date) === month && isDayInSchedule(date, today);
}

/**
 * 週の帯に並べる7日分の枠を返す。
 * 表示月の外や入力上限を超える日は null（空白）にして、曜日の列位置を保つ。
 */
export function weekSlotsInMonth(
  date: string,
  month: string,
  today: string = scheduleToday(),
): (string | null)[] {
  return weekDatesOf(date).map((day) => (isSelectableInMonth(day, month, today) ? day : null));
}

/**
 * 表示月の中で週を送るときに選ぶ日を返す。移動先の週の同じ曜日を優先し、
 * その日が月外ならその週で最も近い月内日にする。月内の日がない週なら undefined。
 */
export function adjacentWeekDayInMonth(
  date: string,
  direction: -1 | 1,
  month: string,
  today: string = scheduleToday(),
): string | undefined {
  const target = shiftWeek(date, direction);
  if (isSelectableInMonth(target, month, today)) return target;
  const days = weekDatesOf(target).filter((day) => isSelectableInMonth(day, month, today));
  // 月内の日は週の中で連続する。月内の範囲が同じ曜日より前なら末尾、後ろなら先頭が最も近い
  const last = days.at(-1);
  return last !== undefined && last < target ? last : days[0];
}

/** 週の日付ボタンの充足表示。FILLED=ミント、SHORT=オレンジ、NEUTRAL=中立。 */
export type DayTone = 'FILLED' | 'SHORT' | 'NEUTRAL';

/**
 * 必要人数と配置数から週の日付ボタンの色を決める。
 * 月次データが未取得（undefined）・必要人数が未設定・開講予定なしで配置なしの日は中立にする。
 */
export function dayTone(
  required: number | null | undefined,
  assigned: number | undefined,
): DayTone {
  if (required === null || required === undefined || assigned === undefined) return 'NEUTRAL';
  if (required === 0 && assigned === 0) return 'NEUTRAL';
  return assigned < required ? 'SHORT' : 'FILLED';
}
