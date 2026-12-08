import { describe, expect, it } from 'vitest';

import {
  buildDayAriaLabel,
  getRequestedJoins,
  isDeadlinePassed,
  listRequestedDates,
} from '../src/features/availabilities/request-period';

describe('listRequestedDates', () => {
  it('期間の両端を含む', () => {
    const dates = listRequestedDates(
      [{ startDate: '2026-01-19', endDate: '2026-01-21' }],
      '2026-01',
    );
    expect([...dates]).toEqual(['2026-01-19', '2026-01-20', '2026-01-21']);
  });

  it('同じ部門の重複や重なりは日付の集合としてまとまる', () => {
    const dates = listRequestedDates(
      [
        { startDate: '2026-01-19', endDate: '2026-01-21' },
        { startDate: '2026-01-20', endDate: '2026-01-22' },
      ],
      '2026-01',
    );
    expect([...dates].sort()).toEqual(['2026-01-19', '2026-01-20', '2026-01-21', '2026-01-22']);
  });

  it('月外の日は含めず、月をまたぐ期間は表示月の分だけ返す', () => {
    const request = { startDate: '2025-12-30', endDate: '2026-02-02' };
    const january = listRequestedDates([request], '2026-01');
    expect(january.size).toBe(31);
    expect(january.has('2025-12-31')).toBe(false);
    expect(january.has('2026-02-01')).toBe(false);
    expect([...listRequestedDates([request], '2026-02')]).toEqual(['2026-02-01', '2026-02-02']);
  });

  it('期間が表示月にかからなければ空', () => {
    expect(
      listRequestedDates([{ startDate: '2026-03-01', endDate: '2026-03-05' }], '2026-01').size,
    ).toBe(0);
  });
});

describe('getRequestedJoins', () => {
  // 2026-01-19 は月曜、2026-01-25 は日曜
  const week = new Set(['2026-01-19', '2026-01-20', '2026-01-24', '2026-01-25', '2026-01-26']);

  it('同じ週で隣り合う対象日は一続きにする', () => {
    expect(getRequestedJoins('2026-01-19', week)).toEqual({ left: false, right: true });
    expect(getRequestedJoins('2026-01-20', week)).toEqual({ left: true, right: false });
  });

  it('週が変わる位置（日曜の右・月曜の左）では区切る', () => {
    expect(getRequestedJoins('2026-01-25', week)).toEqual({ left: true, right: false });
    expect(getRequestedJoins('2026-01-26', week)).toEqual({ left: false, right: false });
  });

  it('月の端（集合に含まれない隣）では区切る', () => {
    expect(getRequestedJoins('2026-01-31', new Set(['2026-01-31']))).toEqual({
      left: false,
      right: false,
    });
  });
});

describe('isDeadlinePassed', () => {
  it('締切当日は受付中、翌日から締切済み', () => {
    expect(isDeadlinePassed('2026-01-15', '2026-01-15')).toBe(false);
    expect(isDeadlinePassed('2026-01-15', '2026-01-16')).toBe(true);
  });
});

describe('buildDayAriaLabel', () => {
  it('日付・編集不可の理由・対象日の順に並べる', () => {
    expect(buildDayAriaLabel('2026年1月19日', '（編集不可）', true)).toBe(
      '2026年1月19日（編集不可）（回答依頼の対象日）',
    );
    expect(buildDayAriaLabel('2026年1月19日', '', true)).toBe('2026年1月19日（回答依頼の対象日）');
    expect(buildDayAriaLabel('2026年1月19日', '', false)).toBe('2026年1月19日');
  });
});
