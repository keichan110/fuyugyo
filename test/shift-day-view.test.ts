import { describe, expect, it } from 'vitest';

import {
  dayTone,
  isDayInSchedule,
  isSameShiftManagerWorkspace,
  isShiftDayLocation,
  resolveShiftDayDate,
  shiftWeek,
  weekDatesOf,
} from '../src/features/shifts/shift-day-view';

describe('日の画面の週', () => {
  it('月曜始まりの7日間を返す（木曜を選んでも月〜日）', () => {
    expect(weekDatesOf('2026-12-03')).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
    ]);
  });

  it('日曜は前日までの週に含め、月曜は週の先頭になる', () => {
    expect(weekDatesOf('2026-12-06')[0]).toBe('2026-11-30');
    expect(weekDatesOf('2026-12-07')[0]).toBe('2026-12-07');
  });

  it('週送りは曜日を維持して月をまたぐ', () => {
    expect(shiftWeek('2026-12-03', 1)).toBe('2026-12-10');
    expect(shiftWeek('2026-12-03', -1)).toBe('2026-11-26');
    expect(shiftWeek('2026-12-31', 1)).toBe('2027-01-07');
  });
});

describe('週の日付の充足表示', () => {
  it('不足はSHORT、充足と過員はFILLEDにする', () => {
    expect(dayTone(2, 1)).toBe('SHORT');
    expect(dayTone(2, 2)).toBe('FILLED');
    expect(dayTone(2, 3)).toBe('FILLED');
  });

  it('月次データが未取得・必要人数が未設定・開講予定なしで配置なしは中立にする', () => {
    expect(dayTone(undefined, undefined)).toBe('NEUTRAL');
    expect(dayTone(2, undefined)).toBe('NEUTRAL');
    expect(dayTone(null, 1)).toBe('NEUTRAL');
    expect(dayTone(0, 0)).toBe('NEUTRAL');
  });
});

describe('日の画面の対象日', () => {
  it('入力上限（翌年同月末）までの日を扱える', () => {
    expect(isDayInSchedule('2027-12-31', '2026-12-18')).toBe(true);
    expect(isDayInSchedule('2028-01-01', '2026-12-18')).toBe(false);
  });

  it('部門が未選択や上限を超える日は対象にしない', () => {
    expect(resolveShiftDayDate({ date: '2026-12-03' }, '2026-12-18')).toBeUndefined();
    expect(
      resolveShiftDayDate({ department: 'ski', date: '2030-01-01' }, '2026-12-18'),
    ).toBeUndefined();
    expect(resolveShiftDayDate({ department: 'ski', date: '2026-12-03' }, '2026-12-18')).toBe(
      '2026-12-03',
    );
  });

  it('シフト管理で部門と日付が揃った現在地だけを日の画面として扱う', () => {
    expect(isShiftDayLocation('/shifts/manage', { department: 'ski', date: '2026-12-03' })).toBe(
      true,
    );
    expect(isShiftDayLocation('/shifts/manage', { department: 'ski' })).toBe(false);
    expect(isShiftDayLocation('/shifts', { department: 'ski', date: '2026-12-03' })).toBe(false);
  });
});

describe('同じ部門のシフト管理内の移動', () => {
  const manage = (search: unknown) => ({ pathname: '/shifts/manage', search });

  it('一覧と日の画面の行き来・日の切り替えは同じ作業として扱う', () => {
    expect(
      isSameShiftManagerWorkspace(
        manage({ department: 'ski' }),
        manage({ department: 'ski', date: '2026-12-03' }),
      ),
    ).toBe(true);
    expect(
      isSameShiftManagerWorkspace(
        manage({ department: 'ski', date: '2026-12-03' }),
        manage({ department: 'ski', date: '2026-12-10' }),
      ),
    ).toBe(true);
  });

  it('別の部門や別の画面への移動は同じ作業として扱わない', () => {
    expect(
      isSameShiftManagerWorkspace(
        manage({ department: 'ski' }),
        manage({ department: 'snowboard' }),
      ),
    ).toBe(false);
    expect(
      isSameShiftManagerWorkspace(manage({ department: 'ski' }), {
        pathname: '/shifts',
        search: {},
      }),
    ).toBe(false);
    expect(isSameShiftManagerWorkspace(manage({}), manage({}))).toBe(false);
  });
});
