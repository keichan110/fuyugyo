import { describe, expect, it } from 'vitest';

import { monthWorkOrdinal } from '../src/features/shifts/components/monthly-placement-data';
import { monthlyStaffingTiles } from '../src/features/shifts/components/monthly-staffing-data';

describe('スマホ月分析の充足タイル', () => {
  it('充足（過員を含む）・不足・未設定の日数と不足の延べ人数を数える', () => {
    const tiles = monthlyStaffingTiles([
      { required: 3, assigned: 3 },
      { required: 2, assigned: 4 },
      { required: 5, assigned: 0 },
      { required: 3, assigned: 2 },
      { required: null, assigned: 1 },
      { required: 0, assigned: 0 },
    ]);
    expect(tiles).toEqual({ total: 6, filled: 2, short: 2, unset: 1, shortfallHeadcount: 6 });
  });
});

describe('今月N日目', () => {
  it('勤務日のうち指定日が何日目かを返し、勤務のない日は null', () => {
    const dates = ['2026-12-10', '2026-12-03', '2026-12-03', '2026-12-20'];
    expect(monthWorkOrdinal(dates, '2026-12-10')).toBe(2);
    expect(monthWorkOrdinal(dates, '2026-12-03')).toBe(1);
    expect(monthWorkOrdinal(dates, '2026-12-04')).toBeNull();
  });
});
