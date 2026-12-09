import { describe, expect, it } from 'vitest';

import {
  cellHasPlacementOrNote,
  planAutoAssignRange,
  validateDateRange,
} from '@/features/shifts/components/auto-assign-range';

// 2027-02 は 28 日まで
const days = Array.from(
  { length: 28 },
  (_, index) => `2027-02-${String(index + 1).padStart(2, '0')}`,
);
const d = (day: number) => `2027-02-${String(day).padStart(2, '0')}`;

describe('validateDateRange', () => {
  it('空欄・月外・逆順を理由つきで弾き、1日と月端は通す', () => {
    expect(validateDateRange('', d(5), days)).toBe('empty');
    expect(validateDateRange(d(5), '', days)).toBe('empty');
    expect(validateDateRange('2027-01-31', d(5), days)).toBe('outside');
    expect(validateDateRange(d(5), '2027-03-01', days)).toBe('outside');
    expect(validateDateRange(d(9), d(3), days)).toBe('reversed');
    expect(validateDateRange(d(5), d(5), days)).toBeNull();
    expect(validateDateRange(d(1), d(28), days)).toBeNull();
  });
});

describe('planAutoAssignRange', () => {
  const base = {
    days,
    isSelectable: (date: string) => !['2027-02-03', '2027-02-04', '2027-02-05'].includes(date),
    isUnset: (date: string) => date === '2027-02-04',
    hasContent: (date: string) => date === '2027-02-07',
  };

  it('両端を含めて、選べない日と配置・備考がある日を除き、未設定の日数を数える', () => {
    const plan = planAutoAssignRange({ ...base, start: d(2), end: d(8) });
    expect(plan).toEqual({ problem: null, dates: [d(2), d(6), d(8)], unsetCount: 1 });
  });

  it('1日だけの期間と月端を扱える', () => {
    expect(planAutoAssignRange({ ...base, start: d(6), end: d(6) })).toMatchObject({
      dates: [d(6)],
    });
    expect(planAutoAssignRange({ ...base, start: d(28), end: d(28) })).toMatchObject({
      dates: [d(28)],
    });
  });

  it('適用できない入力では対象日を返さない', () => {
    expect(planAutoAssignRange({ ...base, start: d(8), end: d(2) })).toEqual({
      problem: 'reversed',
    });
    expect(planAutoAssignRange({ ...base, start: '', end: '' })).toEqual({ problem: 'empty' });
  });
});

describe('cellHasPlacementOrNote', () => {
  const none = { assignedInstructors: [], description: null };

  it('配置のみ・備考のみで true、空白だけの備考と枠なしは false', () => {
    expect(cellHasPlacementOrNote(undefined, undefined)).toBe(false);
    expect(cellHasPlacementOrNote(undefined, none)).toBe(false);
    expect(cellHasPlacementOrNote(undefined, { ...none, description: '  ' })).toBe(false);
    expect(cellHasPlacementOrNote(undefined, { ...none, description: '備考' })).toBe(true);
    expect(
      cellHasPlacementOrNote(undefined, {
        ...none,
        assignedInstructors: [{ id: 'a', displayName: 'A' }],
      }),
    ).toBe(true);
  });

  it('未保存の編集があれば保存済みより優先する', () => {
    const saved = { ...none, description: '保存済みの備考' };
    expect(cellHasPlacementOrNote({ instructorIds: [], description: '' }, saved)).toBe(false);
    expect(cellHasPlacementOrNote({ instructorIds: ['a'], description: '' }, none)).toBe(true);
    expect(cellHasPlacementOrNote({ instructorIds: [], description: '未保存の備考' }, none)).toBe(
      true,
    );
  });
});
