import { describe, expect, it } from 'vitest';

import {
  addDays,
  formatDate,
  isValidCalendarDate,
  JST_OFFSET_MS,
  lastDateOfMonth,
  parseDate,
  WEEKDAY_LABELS,
} from '../src/lib/date';

describe('parseDate / formatDate', () => {
  it('YYYY-MM-DD を UTC 0時に変換し、元の文字列へ戻せる', () => {
    expect(parseDate('2026-12-03').toISOString()).toBe('2026-12-03T00:00:00.000Z');
    expect(formatDate(parseDate('2026-12-03'))).toBe('2026-12-03');
  });
});

describe('addDays', () => {
  it('月またぎの加減算ができる', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('年またぎの加減算ができる', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  });

  it('うるう年の2月29日を扱える', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
  });
});

describe('isValidCalendarDate', () => {
  it('実在する日付を許可する', () => {
    expect(isValidCalendarDate('2026-12-31')).toBe(true);
    expect(isValidCalendarDate('2028-02-29')).toBe(true);
  });

  it('実在しない日付を拒否する', () => {
    expect(isValidCalendarDate('2026-02-31')).toBe(false);
    expect(isValidCalendarDate('2027-02-29')).toBe(false);
    expect(isValidCalendarDate('2026-13-01')).toBe(false);
    expect(isValidCalendarDate('2026-00-10')).toBe(false);
    expect(isValidCalendarDate('2026-04-31')).toBe(false);
  });

  it('年 0〜99 は Date.UTC が 1900 年代へ丸めるため従来どおり拒否する', () => {
    expect(isValidCalendarDate('0050-01-01')).toBe(false);
  });
});

describe('lastDateOfMonth', () => {
  it('月末日を返す', () => {
    expect(lastDateOfMonth('2026-12')).toBe('2026-12-31');
    expect(lastDateOfMonth('2026-04')).toBe('2026-04-30');
    expect(lastDateOfMonth('2026-01')).toBe('2026-01-31');
  });

  it('うるう年の2月を判定する', () => {
    expect(lastDateOfMonth('2028-02')).toBe('2028-02-29');
    expect(lastDateOfMonth('2027-02')).toBe('2027-02-28');
    expect(lastDateOfMonth('2100-02')).toBe('2100-02-28');
    expect(lastDateOfMonth('2000-02')).toBe('2000-02-29');
  });

  it('年 0000〜0099 を暦年として扱う', () => {
    expect(lastDateOfMonth('0050-02')).toBe('0050-02-28');
    expect(lastDateOfMonth('0004-02')).toBe('0004-02-29');
    expect(lastDateOfMonth('0000-12')).toBe('0000-12-31');
  });

  it('不正な月は RangeError を投げる', () => {
    expect(() => lastDateOfMonth('2026-13')).toThrow(RangeError);
    expect(() => lastDateOfMonth('2026-00')).toThrow(RangeError);
    expect(() => lastDateOfMonth('abcd-ef')).toThrow(RangeError);
  });
});

describe('定数', () => {
  it('JST は UTC より 9 時間進む', () => {
    expect(JST_OFFSET_MS).toBe(9 * 60 * 60 * 1000);
  });

  it('曜日ラベルは getUTCDay の値で引ける', () => {
    expect(WEEKDAY_LABELS).toEqual(['日', '月', '火', '水', '木', '金', '土']);
    expect(WEEKDAY_LABELS[parseDate('2026-12-03').getUTCDay()]).toBe('木');
  });
});
