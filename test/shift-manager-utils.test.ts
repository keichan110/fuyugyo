import { describe, expect, it } from 'vitest';

import {
  bulkEditableDays,
  editableDays,
  isPublishedCell,
} from '@/features/shifts/components/shift-manager-utils';

const shiftByCell = new Map([
  ['2026-01-10:lesson', { status: 'DRAFT' as const }],
  ['2026-01-11:lesson', { status: 'PUBLISHED' as const }],
  ['2026-01-12:other', { status: 'PUBLISHED' as const }],
]);

describe('isPublishedCell', () => {
  it('公開済みだけ true にし、枠なしと下書きは false にする', () => {
    expect(isPublishedCell(shiftByCell, '2026-01-11:lesson')).toBe(true);
    expect(isPublishedCell(shiftByCell, '2026-01-10:lesson')).toBe(false);
    expect(isPublishedCell(shiftByCell, '2026-01-13:lesson')).toBe(false);
  });
});

describe('editableDays', () => {
  it('空枠・下書きを残し、指定種別の公開済み日だけを除いて順序を保つ', () => {
    const days = ['2026-01-10', '2026-01-11', '2026-01-12', '2026-01-13'];
    // 12 日は別種別でのみ公開済みなので lesson では編集できる
    expect(editableDays(days, 'lesson', shiftByCell)).toEqual([
      '2026-01-10',
      '2026-01-12',
      '2026-01-13',
    ]);
  });
});

describe('bulkEditableDays', () => {
  it('今日以前を除き、明日以降の日付の順序を保つ', () => {
    expect(
      bulkEditableDays(['2026-01-09', '2026-01-10', '2026-01-11', '2026-01-12'], '2026-01-10'),
    ).toEqual(['2026-01-11', '2026-01-12']);
  });
});
