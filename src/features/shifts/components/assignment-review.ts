import type { Availability } from '@/features/availabilities/schema';

import { splitStreaks } from '../operating-streaks';
import type { FrameComposition } from '../qualification-composition';
import type { AutoAssignContext } from '../schema';
import type { CellAssignment } from '../workload';
import type { DayAssignments } from './calendar-events';

export type ReviewKind = 'shortage' | 'availability' | 'streak' | 'qualification';

export type AssignmentReviewDay = {
  date: string;
  issues: { kind: ReviewKind; text: string }[];
};

type AssignmentReviewInput = {
  days: string[];
  departmentCode: string;
  assignmentsByDay: DayAssignments;
  savedAssignments: CellAssignment[];
  stagedAssignments: CellAssignment[];
  requiredByDay: ReadonlyMap<string, number | null> | null;
  compositionByDay: ReadonlyMap<string, FrameComposition> | null;
  availabilities: Availability[] | undefined;
  context: AutoAssignContext | undefined;
  /** 配置者の表示名。候補（コンテキストの指導員）にいない人の名前を解決する */
  nameById: ReadonlyMap<string, string>;
  /** 現在案の稼働日（日付順）。取得前は undefined で、連勤を判定しない */
  operatingDays: string[] | undefined;
};

/**
 * 表示中の枠の要確認事項を、現在案から導出する。
 * 連勤は自動割当と同じ現部門・全種別の稼働日連勤で、シーズン内の月外勤務と未保存編集を含める。
 * 表示中の種別に配置がない日でも、その人の勤務日なら連勤を載せる。
 */
export function buildAssignmentReview(input: AssignmentReviewInput): AssignmentReviewDay[] {
  const {
    days,
    departmentCode,
    assignmentsByDay,
    savedAssignments,
    stagedAssignments,
    requiredByDay,
    compositionByDay,
    availabilities,
    context,
    nameById,
    operatingDays,
  } = input;
  const availabilityByPersonDay = new Map(
    (availabilities ?? []).map((item) => [`${item.instructorId}:${item.date}`, item]),
  );
  // 当月は月次データを使い、月外の勤務日だけをコンテキストから補う。
  const firstDay = days[0];
  if (!firstDay) {
    return [];
  }
  const month = firstDay.slice(0, 7);
  const stagedKeys = new Set(stagedAssignments.map((cell) => `${cell.date}:${cell.shiftTypeId}`));
  const currentAssignments = [
    ...savedAssignments.filter(
      (cell) =>
        cell.departmentCode !== departmentCode ||
        !stagedKeys.has(`${cell.date}:${cell.shiftTypeId}`),
    ),
    ...stagedAssignments,
  ];
  const workDatesByPerson = new Map<string, Set<string>>();
  const addWorkDate = (instructorId: string, date: string) => {
    const dates = workDatesByPerson.get(instructorId) ?? new Set<string>();
    dates.add(date);
    workDatesByPerson.set(instructorId, dates);
  };
  for (const { instructorId, date } of context?.departmentWorkDays ?? []) {
    if (!date.startsWith(month)) addWorkDate(instructorId, date);
  }
  for (const cell of currentAssignments) {
    if (cell.departmentCode !== departmentCode) {
      continue;
    }
    for (const id of cell.instructorIds) addWorkDate(id, cell.date);
  }
  const candidateNames = (context?.instructors ?? []).map(
    (person) => [person.id, person.displayName] as const,
  );
  const streakTexts = describeLongStreaks(
    operatingDays,
    workDatesByPerson,
    new Map([...nameById, ...candidateNames]),
  );
  return days.map((date) => {
    const assigned = assignmentsByDay.get(date) ?? [];
    const issues: AssignmentReviewDay['issues'] = [];
    const required = requiredByDay?.get(date);
    if (required != null && assigned.length < required) {
      issues.push({
        kind: 'shortage',
        text: `${required - assigned.length}名不足（配置${assigned.length} / 必要${required}名）`,
      });
    }
    for (const person of assigned) {
      const availability = availabilityByPersonDay.get(`${person.id}:${date}`);
      if (availability && availability.type !== 'AVAILABLE') {
        issues.push({
          kind: 'availability',
          text: `${person.name}：${availability.type === 'AVOID' ? '要調整' : '勤務不可'}${availability.note ? `（${availability.note}）` : ''}`,
        });
      }
    }
    for (const text of streakTexts.get(date) ?? []) {
      issues.push({ kind: 'streak', text });
    }
    for (const reason of compositionByDay?.get(date)?.reasons ?? []) {
      issues.push({ kind: 'qualification', text: reason });
    }
    return { date, issues };
  });
}

/**
 * 稼働日で4連勤以上になる区間を求め、区間内の日付ごとの表示文へ変換する。
 * 自動割当の候補かどうかに関係なく、勤務日のある全員を判定する。
 */
function describeLongStreaks(
  operatingDays: string[] | undefined,
  workDatesByPerson: ReadonlyMap<string, ReadonlySet<string>>,
  nameById: ReadonlyMap<string, string>,
): Map<string, string[]> {
  const textsByDate = new Map<string, string[]>();
  if (!operatingDays) return textsByDate;
  const positions = new Map(operatingDays.map((date, position) => [date, position]));
  for (const [instructorId, workDates] of workDatesByPerson) {
    const worked = [...workDates].flatMap((date) => positions.get(date) ?? []);
    for (const streak of splitStreaks(worked)) {
      if (streak.length < 4) continue;
      const dates = streak.flatMap((position) => operatingDays[position] ?? []);
      const from = monthDay(dates[0] ?? '');
      const to = monthDay(dates.at(-1) ?? '');
      // 表示月の勤務者は月次データから名前が登録されるため、未解決になるのは表示月外だけで働く人
      const name = nameById.get(instructorId) ?? '氏名未取得';
      const text = `${name}：${streak.length}連勤（稼働日 ${from}〜${to}）`;
      for (const date of dates) {
        textsByDate.set(date, [...(textsByDate.get(date) ?? []), text]);
      }
    }
  }
  return textsByDate;
}

function monthDay(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
}
