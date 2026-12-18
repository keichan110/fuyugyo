import { describe, expect, it } from 'vitest';

import {
  getRequestProgress,
  listMonthRequests,
} from '../src/features/availabilities/request-progress';

const period = { startDate: '2026-12-26', endDate: '2027-01-04' };
const value = { type: 'AVAILABLE', note: null } as const;

/** 保存済みの日と未保存の日を指定して回答状況を求める。 */
function progress({
  month = '2026-12',
  today = '2026-12-17',
  request: selectedRequest = period,
  locked = [],
  saved = [],
  staged = [],
}: {
  month?: string;
  today?: string;
  request?: typeof period;
  locked?: string[];
  saved?: string[];
  staged?: string[];
}) {
  const answered = new Set([...saved, ...staged]);
  return getRequestProgress({
    request: selectedRequest,
    month,
    today,
    lockedDates: new Set(locked),
    saved: new Map(saved.map((date) => [date, value])),
    getCurrent: (date) => (answered.has(date) ? value : undefined),
  });
}

const december = [
  '2026-12-26',
  '2026-12-27',
  '2026-12-28',
  '2026-12-29',
  '2026-12-30',
  '2026-12-31',
];

describe('getRequestProgress', () => {
  it('表示月と対象期間が重なる日だけを数える', () => {
    expect(progress({})).toEqual({ kind: 'unfilled', dates: december });
    expect(progress({ month: '2027-01' })).toEqual({
      kind: 'unfilled',
      dates: ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'],
    });
  });

  it('当日以前とロック日と入力済みの日を除く', () => {
    expect(
      progress({ today: '2026-12-28', locked: ['2026-12-29'], saved: ['2026-12-30'] }),
    ).toEqual({ kind: 'unfilled', dates: ['2026-12-31'] });
  });

  it('入力できる対象日がなければ no-target', () => {
    expect(progress({ today: '2027-01-01' })).toEqual({ kind: 'no-target' });
    expect(
      progress({
        today: '2026-12-31',
        request: { startDate: '2026-12-31', endDate: '2026-12-31' },
      }),
    ).toEqual({ kind: 'no-target' });
    expect(progress({ locked: december })).toEqual({ kind: 'no-target' });
  });

  it('保存済みで埋まれば回答済み、未保存を含めて埋まれば未保存', () => {
    expect(progress({ saved: december })).toEqual({ kind: 'answered' });
    expect(progress({ saved: december.slice(1), staged: december.slice(0, 1) })).toEqual({
      kind: 'unsaved',
    });
  });
});

describe('listMonthRequests', () => {
  const request = (
    departmentCode: 'ski' | 'snowboard',
    deadlineDate: string,
    startDate = '2026-12-26',
    endDate = '2027-01-04',
  ) => ({ departmentCode, deadlineDate, startDate, endDate });

  it('締切日の昇順、同日は部門コード順に並べる', () => {
    const earlier = request('snowboard', '2026-12-18');
    const later = request('ski', '2026-12-20');
    expect(listMonthRequests([later, earlier], '2026-12')).toEqual([earlier, later]);
    expect(
      listMonthRequests(
        [request('snowboard', '2026-12-20'), request('ski', '2026-12-20')],
        '2027-01',
      ).map((item) => item.departmentCode),
    ).toEqual(['ski', 'snowboard']);
  });

  it('表示月に重ならない依頼を除く', () => {
    expect(listMonthRequests([request('ski', '2026-12-20')], '2027-02')).toEqual([]);
    expect(listMonthRequests([request('ski', '2026-12-20')], '2026-11')).toEqual([]);
  });
});
