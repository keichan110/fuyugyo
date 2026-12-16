import { describe, expect, it } from 'vitest';

import {
  getDeadlineStatus,
  isDeadlinePassed,
  isRequestEnded,
} from '../src/features/availability-requests/request-dates';

describe('isDeadlinePassed', () => {
  it('締切当日は受付中、翌日から締切済み', () => {
    expect(isDeadlinePassed('2027-01-15', '2027-01-15')).toBe(false);
    expect(isDeadlinePassed('2027-01-15', '2027-01-16')).toBe(true);
  });
});

describe('isRequestEnded', () => {
  it('対象終了日当日は表示対象、翌日から終了', () => {
    expect(isRequestEnded('2027-01-31', '2027-01-31')).toBe(false);
    expect(isRequestEnded('2027-01-31', '2027-02-01')).toBe(true);
  });
});

describe('getDeadlineStatus', () => {
  it('4日前までは通常、3日前から間近、当日、翌日から超過', () => {
    expect(getDeadlineStatus('2026-12-20', '2026-12-16')).toEqual({ kind: 'open' });
    expect(getDeadlineStatus('2026-12-20', '2026-12-17')).toEqual({
      kind: 'soon',
      remainingDays: 3,
    });
    expect(getDeadlineStatus('2026-12-20', '2026-12-19')).toEqual({
      kind: 'soon',
      remainingDays: 1,
    });
    expect(getDeadlineStatus('2026-12-20', '2026-12-20')).toEqual({ kind: 'today' });
    expect(getDeadlineStatus('2026-12-20', '2026-12-21')).toEqual({ kind: 'passed' });
  });

  it('年をまたいでも暦日の差で数える', () => {
    expect(getDeadlineStatus('2027-01-02', '2026-12-30')).toEqual({
      kind: 'soon',
      remainingDays: 3,
    });
  });
});
