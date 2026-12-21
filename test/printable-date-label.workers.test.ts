import { describe, expect, it } from 'vitest';

import { printableDateLabel } from '../src/features/shifts/printable-table';

describe('printableDateLabel', () => {
  it('日付を「5（土）」「12（月・祝）」のように曜日・祝日付きで表す', () => {
    expect(printableDateLabel('2026-01-01')).toBe('1（木・祝）');
    expect(printableDateLabel('2026-01-03')).toBe('3（土）');
    expect(printableDateLabel('2026-01-12')).toBe('12（月・祝）');
  });
});
