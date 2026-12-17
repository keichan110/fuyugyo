import { describe, expect, it } from 'vitest';

import {
  listOperatingDays,
  splitStreaks,
  streakCost,
  totalStreakCost,
} from '../src/features/shifts/operating-streaks';

const slot = (date: string, shiftTypeId = 'lesson') => ({ date, shiftTypeId });

describe('listOperatingDays', () => {
  it('必要人数と配置の枠を日付で重複除去して昇順に並べる', () => {
    expect(
      listOperatingDays({
        period: { from: '2027-01-01', to: '2027-01-31' },
        requiredSlots: [slot('2027-01-10'), slot('2027-01-09')],
        staffedSlots: [slot('2027-01-09', 'group'), slot('2026-12-27')],
      }),
    ).toEqual(['2026-12-27', '2027-01-09', '2027-01-10']);
  });

  it('対象期間を含むシーズンの外は含めない', () => {
    expect(
      listOperatingDays({
        period: { from: '2026-09-01', to: '2026-09-30' },
        requiredSlots: [slot('2026-08-31'), slot('2026-09-01'), slot('2027-08-31')],
        staffedSlots: [slot('2027-09-01')],
      }),
    ).toEqual(['2026-09-01', '2027-08-31']);
  });
});

describe('splitStreaks', () => {
  it('通し番号が連続する区間に分ける', () => {
    expect(splitStreaks(new Set([5, 0, 1, 4, 2, 9]))).toEqual([[0, 1, 2], [4, 5], [9]]);
    expect(splitStreaks([])).toEqual([]);
  });
});

describe('streakCost', () => {
  it.each([
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 100],
    // 100 × (1 + √2)
    [4, 241],
    // 100 × (1 + √2 + √3)
    [5, 415],
  ])('%i連勤のコストは%i', (length, cost) => {
    expect(streakCost(length)).toBe(cost);
  });
});

describe('totalStreakCost', () => {
  it('区間ごとのコストを合計する', () => {
    // 3連勤（100）と4連勤（241）
    expect(totalStreakCost(new Set([10, 0, 1, 2, 7, 8, 9]))).toBe(341);
    expect(totalStreakCost([])).toBe(0);
  });
});
