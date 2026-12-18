import { describe, expect, it } from 'vitest';

import { parseShiftManagerSearch } from '../src/features/shifts/manager-search';

describe('シフト管理の部門入口', () => {
  it('明示的な部門指定がなければ入口を表示する', () => {
    expect(parseShiftManagerSearch({})).toEqual({});
  });

  it.each(['ski', 'snowboard'])('有効な部門%sはURLから復元できる', (department) => {
    expect(parseShiftManagerSearch({ department })).toEqual({ department });
  });

  it.each(['', 'unknown', ['ski', 'snowboard'], null, 123].map((value) => [value]))(
    '不正な部門指定%sで別部門に入らない',
    (department) => {
      expect(parseShiftManagerSearch({ department })).toEqual({});
    },
  );

  it('部門以外のクエリを編集画面に引き継がない', () => {
    expect(parseShiftManagerSearch({ department: 'ski', unexpected: 'snowboard' })).toEqual({
      department: 'ski',
    });
  });

  it('部門が選択済みで実在する日付だけを日の画面の対象日として復元する', () => {
    expect(parseShiftManagerSearch({ department: 'ski', date: '2026-12-03' })).toEqual({
      department: 'ski',
      date: '2026-12-03',
    });
  });

  it.each(
    ['2026-02-30', '2026-13-01', '2026-1-1', '20261203', '', 20261203, ['2026-12-03']].map(
      (value) => [value],
    ),
  )('実在しない日付%sは対象日にしない', (date) => {
    expect(parseShiftManagerSearch({ department: 'ski', date })).toEqual({ department: 'ski' });
  });

  it('部門が未選択なら日付だけでは日の画面を開かない', () => {
    expect(parseShiftManagerSearch({ date: '2026-12-03' })).toEqual({});
    expect(parseShiftManagerSearch({ department: 'unknown', date: '2026-12-03' })).toEqual({});
  });

  it('候補者から人別分析を開いた履歴の目印は、有効な日付があるときだけ復元する', () => {
    expect(
      parseShiftManagerSearch({ department: 'ski', date: '2026-12-03', analysis: 'person' }),
    ).toEqual({ department: 'ski', date: '2026-12-03', analysis: 'person' });
    expect(parseShiftManagerSearch({ department: 'ski', analysis: 'person' })).toEqual({
      department: 'ski',
    });
    expect(
      parseShiftManagerSearch({ department: 'ski', date: '2026-12-03', analysis: 'other' }),
    ).toEqual({ department: 'ski', date: '2026-12-03' });
  });
});
