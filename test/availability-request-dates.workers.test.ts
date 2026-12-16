import { describe, expect, it } from 'vitest';

import {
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
