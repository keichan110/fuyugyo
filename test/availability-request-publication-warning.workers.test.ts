import { describe, expect, it } from 'vitest';

import { findPublicationConflict } from '../src/features/availability-requests/publication-warning';
import { resolveReminderStage } from '../src/features/availability-requests/reminders/api';
import type { AvailabilityRequest } from '../src/features/availability-requests/schema';

const request: AvailabilityRequest = {
  id: 'request-1',
  departmentCode: 'ski',
  startDate: '2027-01-10',
  endDate: '2027-01-20',
  deadlineDate: '2027-01-05',
};

/** 日本時間の指定日 10 時。 */
const jst = (date: string) => new Date(`${date}T10:00:00+09:00`);

describe('findPublicationConflict', () => {
  it('対象期間に重なる新規公開日があり締切日以前なら依頼を返す', () => {
    expect(findPublicationConflict(request, ['2027-01-20'], jst('2027-01-04'))).toBe(request);
    expect(findPublicationConflict(request, ['2027-01-10'], jst('2027-01-01'))).toBe(request);
    expect(findPublicationConflict(request, ['2027-01-12'], jst('2027-01-05'))).toBe(request);
  });

  it.each([
    ['期間と重ならない', ['2027-01-09', '2027-01-21'], '2027-01-04'],
    ['新規公開日がない（公開取り消しのみ）', [], '2027-01-04'],
    ['締切翌日', ['2027-01-12'], '2027-01-06'],
  ])('警告しない: %s', (_name, dates, today) => {
    expect(findPublicationConflict(request, dates, jst(today))).toBeNull();
  });

  it('依頼が未設定なら警告しない', () => {
    expect(findPublicationConflict(null, ['2027-01-12'], jst('2027-01-01'))).toBeNull();
    expect(findPublicationConflict(undefined, ['2027-01-12'], jst('2027-01-01'))).toBeNull();
  });

  it('日本時間で今日を判定する', () => {
    // UTC では 2027-01-05 だが日本時間は締切翌日の 2027-01-06 になる
    expect(
      findPublicationConflict(request, ['2027-01-12'], new Date('2027-01-05T16:00:00Z')),
    ).toBeNull();
  });
});

describe('resolveReminderStage', () => {
  it.each([
    ['2027-01-01', null],
    ['2027-01-02', 'd3'],
    ['2027-01-03', 'd3'],
    ['2027-01-04', 'd1'],
    ['2027-01-05', null],
    ['2027-01-06', null],
  ])('締切 2027-01-05 に対し %s は %s', (today, expected) => {
    expect(resolveReminderStage('2027-01-05', today)).toBe(expected);
  });
});
