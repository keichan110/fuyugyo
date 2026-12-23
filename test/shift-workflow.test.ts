import { describe, expect, it } from 'vitest';

import {
  countStaffingDays,
  describePublicationProgress,
  findPublishableThrough,
  formatMonthDay,
  resolveInitialThrough,
  summarizePublicationProgress,
  type PublicationDay,
} from '../src/features/shifts/components/shift-workflow';
import type { ShiftViewItem } from '../src/features/shifts/schema';
import type { StaffingStatus } from '../src/features/shifts/staffing';

/** 「公開済みか」と充足状況から1日分を作る。日付は 2027-01-01 からの連番。 */
function days(...specs: Array<[published: boolean, staffing: StaffingStatus]>): PublicationDay[] {
  return specs.map(([published, staffing], index) => ({
    date: `2027-01-${String(index + 1).padStart(2, '0')}`,
    published,
    staffing,
  }));
}

describe('公開できる範囲の最終日', () => {
  it('公開済みの次の日から、充足が続く最後の日までを返す', () => {
    expect(
      findPublishableThrough(
        days(
          [true, 'FILLED'],
          [false, 'FILLED'],
          [false, 'FILLED'],
          [false, 'SHORT'],
          [false, 'FILLED'],
        ),
      ),
    ).toBe('2027-01-03');
  });

  it('途中で不足が挟まると、その手前までになる', () => {
    expect(
      findPublishableThrough(days([false, 'FILLED'], [false, 'SHORT'], [false, 'FILLED'])),
    ).toBe('2027-01-01');
  });

  it('必要人数0の日（開講予定なし）は充足として範囲に含める', () => {
    expect(
      findPublishableThrough(days([false, 'FILLED'], [false, 'NOT_PLANNED'], [false, 'FILLED'])),
    ).toBe('2027-01-03');
  });

  it('必要人数が未設定の日で範囲が途切れる', () => {
    expect(findPublishableThrough(days([false, 'FILLED'], [false, 'UNSET']))).toBe('2027-01-01');
  });

  it('最初の未公開日が不足・未設定なら範囲はなし', () => {
    expect(
      findPublishableThrough(days([true, 'FILLED'], [false, 'SHORT'], [false, 'FILLED'])),
    ).toBe(null);
    expect(findPublishableThrough(days([false, 'UNSET'], [false, 'FILLED']))).toBe(null);
  });

  it('全日公開済みなら範囲はなし', () => {
    expect(findPublishableThrough(days([true, 'FILLED'], [true, 'FILLED']))).toBe(null);
  });

  it('未公開日の間に公開済みの日があっても、最初の未公開日から調べる', () => {
    expect(
      findPublishableThrough(
        days([true, 'FILLED'], [false, 'FILLED'], [true, 'FILLED'], [false, 'FILLED']),
      ),
    ).toBe('2027-01-04');
    // 公開済みの日自体が不足でも、保存済みの充足状況で範囲を途切れさせる
    expect(
      findPublishableThrough(days([false, 'FILLED'], [true, 'SHORT'], [false, 'FILLED'])),
    ).toBe('2027-01-01');
  });

  it('日がなければ範囲はなし', () => {
    expect(findPublishableThrough([])).toBe(null);
  });
});

describe('公開の進み具合', () => {
  it('公開済みの実日数と最後の公開済み日、公開できる範囲を集計する', () => {
    const progress = summarizePublicationProgress(
      days(
        [true, 'FILLED'],
        [true, 'FILLED'],
        [false, 'FILLED'],
        [false, 'FILLED'],
        [false, 'SHORT'],
      ),
    );
    expect(progress).toEqual({
      publishedCount: 2,
      lastPublishedDate: '2027-01-02',
      publishableThrough: '2027-01-04',
      allPublished: false,
    });
    expect(describePublicationProgress(progress, false)).toBe(
      '1/2 まで公開済み・1/4 まで公開できます',
    );
  });

  it('公開済みの日が飛んでいても、実日数を数える', () => {
    const progress = summarizePublicationProgress(
      days([true, 'FILLED'], [false, 'FILLED'], [true, 'FILLED']),
    );
    expect(progress.publishedCount).toBe(2);
    expect(progress.lastPublishedDate).toBe('2027-01-03');
  });

  it('文言を状況ごとに切り替える', () => {
    const none = summarizePublicationProgress(days([false, 'SHORT']));
    expect(describePublicationProgress(none, false)).toBe(
      'まだ公開していません・次の日の配置が揃うと公開できます',
    );
    const all = summarizePublicationProgress(days([true, 'FILLED']));
    expect(describePublicationProgress(all, false)).toBe('すべて公開済みです');
    expect(describePublicationProgress(none, true)).toBe(
      '未保存の変更があります。保存すると公開範囲を変更できます',
    );
  });
});

describe('配置の日数', () => {
  it('充足・不足・必要人数未設定に分ける（必要人数0と過員は充足）', () => {
    const dates = ['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'];
    const required = new Map<string, number | null>([
      ['2027-01-01', 2],
      ['2027-01-02', 2],
      ['2027-01-03', 0],
      ['2027-01-04', null],
      ['2027-01-05', 1],
    ]);
    const assigned = new Map<string, string[]>([
      ['2027-01-01', ['a', 'b']],
      ['2027-01-02', ['a']],
      ['2027-01-05', ['a', 'b']],
    ]);
    expect(countStaffingDays(dates, required, assigned)).toEqual({
      fulfilled: 3,
      short: 1,
      unset: 1,
    });
  });
});

describe('公開ダイアログの最終日の初期値', () => {
  function publishedShift(date: string): ShiftViewItem {
    return {
      id: date,
      date,
      status: 'PUBLISHED',
      revision: 1,
      requiredCount: 1,
      description: null,
      department: { name: 'スキー', code: 'ski' },
      shiftType: { id: 'lesson', name: '一般' },
      assignedInstructors: [],
    };
  }

  it('提案があれば提案を、なければ最後の公開済み日、なければ未選択にする', () => {
    const dates = ['2027-01-01', '2027-01-02', '2027-01-03'];
    const saved = new Map([
      ['2027-01-01:lesson', publishedShift('2027-01-01')],
      ['2027-01-02:lesson', publishedShift('2027-01-02')],
    ]);
    expect(resolveInitialThrough('2027-01-03', dates, 'lesson', saved)).toBe('2027-01-03');
    expect(resolveInitialThrough(null, dates, 'lesson', saved)).toBe('2027-01-02');
    expect(resolveInitialThrough(null, dates, 'lesson', new Map())).toBe(null);
  });
});

describe('日付の表示', () => {
  it('M/D 形式にする', () => {
    expect(formatMonthDay('2027-01-10')).toBe('1/10');
    expect(formatMonthDay('2027-12-05')).toBe('12/5');
  });
});
