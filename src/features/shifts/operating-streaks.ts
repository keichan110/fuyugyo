/**
 * 稼働日（開講してシフトが組まれる日）を単位とする連勤の計算。
 * 自動割当の評価と月の要確認一覧で同じ数え方をするため、ここに集約する。
 * 暦日で数える個人の負荷表示（`workload.ts`）とは別物。
 */

import type { AutoAssignContext } from './schema';
import { seasonRangeForDate } from './workload';

/**
 * 稼働日を日付順で返す。必要人数が1名以上の枠か、配置が1名以上の枠がある日を
 * 稼働日とし、対象期間の開始日を含むシーズン内に限る。
 */
export function listOperatingDays(
  context: Pick<AutoAssignContext, 'period' | 'requiredSlots' | 'staffedSlots'>,
): string[] {
  const season = seasonRangeForDate(context.period.from);
  const dates = new Set<string>();
  for (const { date } of [...context.requiredSlots, ...context.staffedSlots]) {
    if (date >= season.from && date <= season.to) dates.add(date);
  }
  return [...dates].sort();
}

/**
 * 稼働日の通し番号の集合を、番号が連続する区間（＝稼働日連勤）へ分ける。
 * @param positions - 勤務した稼働日の通し番号。重複なし・順不同可
 * @returns 昇順の区間。区間の中身も昇順の通し番号
 */
export function splitStreaks(positions: Iterable<number>): number[][] {
  const streaks: number[][] = [];
  let current: number[] = [];
  let previous: number | undefined;
  for (const position of [...positions].sort((left, right) => left - right)) {
    if (previous === undefined || position - previous !== 1) {
      current = [];
      streaks.push(current);
    }
    current.push(position);
    previous = position;
  }
  return streaks;
}

// 探索中に何度も呼ばれるため、長さごとの値を使い回す。添字が連勤の長さ。
const streakCosts = [0, 0, 0];
const streakRootSums = [0, 0, 0];

/**
 * 長さ `length` の連勤1つ分のコスト。3日目から `√(日数 − 2)` を積み、100倍して整数にする。
 * 長くなるほど1日あたりの増分が大きくなる。
 */
export function streakCost(length: number): number {
  while (streakCosts.length <= length) {
    const days = streakCosts.length;
    const sum = (streakRootSums[days - 1] ?? 0) + Math.sqrt(days - 2);
    streakRootSums.push(sum);
    streakCosts.push(Math.round(100 * sum));
  }
  return streakCosts[length] ?? 0;
}

/**
 * 勤務した稼働日の通し番号から、全区間の {@link streakCost} の合計を求める。
 * 探索中に繰り返し呼ぶため、{@link splitStreaks} のように区間の配列は作らない。
 */
export function totalStreakCost(positions: Iterable<number>): number {
  let total = 0;
  let length = 0;
  let previous: number | undefined;
  for (const position of [...positions].sort((left, right) => left - right)) {
    if (previous !== undefined && position - previous !== 1) {
      total += streakCost(length);
      length = 0;
    }
    length += 1;
    previous = position;
  }
  return total + streakCost(length);
}
