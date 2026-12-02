import { describe, expect, it } from 'vitest';

import type { AvailabilityStatusResponse } from '../src/features/availabilities/schema';
import {
  mergeStatusResponses,
  splitStatusRange,
} from '../src/features/availabilities/status-range';

function person(id: string, dates: string[]) {
  return {
    instructorId: id,
    name: `名前${id}`,
    unansweredCount: dates.length,
    unansweredDates: dates,
    lineLinked: true,
  };
}

describe('回答状況の期間分割', () => {
  it('62日以内なら1区間のまま返す', () => {
    expect(splitStatusRange('2027-01-01', '2027-03-03')).toEqual([
      { from: '2027-01-01', to: '2027-03-03' },
    ]);
  });

  it('63日以上は重ならない区間に分け、全日を過不足なく覆う', () => {
    expect(splitStatusRange('2027-01-01', '2027-03-04')).toEqual([
      { from: '2027-01-01', to: '2027-03-03' },
      { from: '2027-03-04', to: '2027-03-04' },
    ]);
    expect(splitStatusRange('2027-01-01', '2027-06-30')).toEqual([
      { from: '2027-01-01', to: '2027-03-03' },
      { from: '2027-03-04', to: '2027-05-04' },
      { from: '2027-05-05', to: '2027-06-30' },
    ]);
  });
});

describe('区間ごとの回答状況の合算', () => {
  it('各人の未入力日と日数を区間をまたいで合算し、既存の並びを保つ', () => {
    const first: AvailabilityStatusResponse = {
      countFrom: '2027-01-10',
      to: '2027-03-03',
      instructors: [person('b', ['2027-01-10']), person('a', [])],
    };
    const second: AvailabilityStatusResponse = {
      countFrom: '2027-03-04',
      to: '2027-04-01',
      instructors: [person('b', ['2027-03-05', '2027-03-06']), person('a', ['2027-03-04'])],
    };
    const merged = mergeStatusResponses([first, second], '2027-04-01');
    expect(merged.countFrom).toBe('2027-01-10');
    expect(merged.to).toBe('2027-04-01');
    expect(merged.instructors.map((p) => [p.instructorId, p.unansweredCount])).toEqual([
      ['b', 3],
      ['a', 1],
    ]);
    expect(merged.instructors[0]?.unansweredDates).toEqual([
      '2027-01-10',
      '2027-03-05',
      '2027-03-06',
    ]);
  });

  it('集計対象外の区間は無視し、全区間が対象外なら countFrom は null', () => {
    const skipped: AvailabilityStatusResponse = {
      countFrom: null,
      to: '2027-03-03',
      instructors: [],
    };
    const counted: AvailabilityStatusResponse = {
      countFrom: '2027-03-04',
      to: '2027-04-01',
      instructors: [person('a', ['2027-03-04'])],
    };
    const merged = mergeStatusResponses([skipped, counted], '2027-04-01');
    expect(merged.countFrom).toBe('2027-03-04');
    expect(merged.instructors).toHaveLength(1);
    expect(mergeStatusResponses([skipped], '2027-03-03')).toEqual({
      countFrom: null,
      to: '2027-03-03',
      instructors: [],
    });
  });
});
