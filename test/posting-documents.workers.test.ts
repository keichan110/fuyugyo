import { describe, expect, it } from 'vitest';

import { buildPostingDocuments } from '../src/features/postings/posting-documents';
import { renderPostingHtml } from '../src/features/postings/posting-html';
import { buildPostingSheet } from '../src/features/postings/posting-sheet';
import type { PublishedShift } from '../src/features/shifts/api';
import { scheduleToday } from '../src/lib/schedule-date-range';

/** 掲示用シフト表の行生成と HTML 生成の単体テスト */

function shift(
  date: string,
  names: string[],
  { code = 'ski', type = '一般' }: { code?: 'ski' | 'snowboard'; type?: string } = {},
): PublishedShift {
  return {
    date,
    department: { code, name: code },
    shiftType: { id: type, name: type },
    assignedInstructors: names.map((displayName, index) => ({ id: `${index}`, displayName })),
  };
}

function build(shifts: PublishedShift[], createdDate = '2027-01-08') {
  return buildPostingSheet({ departmentCode: 'ski', createdDate, shifts });
}

describe('buildPostingSheet', () => {
  it('割当のある初日から最終日までを、空の日を含めて月ごとに並べる', () => {
    const sheet = build([shift('2026-12-30', ['佐藤 健一']), shift('2027-01-02', ['佐藤 健二'])]);

    expect(sheet).toMatchObject({
      seasonStartYear: 2026,
      firstDate: '2026-12-30',
      lastDate: '2027-01-02',
    });
    expect(sheet?.months.map((month) => month.month)).toEqual(['2026-12', '2027-01']);
    expect(
      sheet?.months.flatMap((month) => month.rows).map((row) => [row.date, row.groups.length]),
    ).toEqual([
      ['2026-12-30', 1],
      ['2026-12-31', 0],
      ['2027-01-01', 0],
      ['2027-01-02', 1],
    ]);
  });

  it('シーズン外・他部門・担当者なしの枠は期間にも行にも含めない', () => {
    const sheet = build([
      shift('2026-08-31', ['前 季']),
      shift('2026-09-01', ['開始 日']),
      shift('2027-08-31', ['終了 日']),
      shift('2027-09-01', ['次 季']),
      shift('2026-08-31', ['別 部門'], { code: 'snowboard' }),
      shift('2027-07-01', []),
    ]);

    expect(sheet?.firstDate).toBe('2026-09-01');
    expect(sheet?.lastDate).toBe('2027-08-31');
  });

  it('対象の割当がなければ null を返す', () => {
    expect(build([])).toBeNull();
    expect(build([shift('2027-01-10', [])])).toBeNull();
  });

  it('JST の日付が変わる瞬間にシーズンが切り替わる', () => {
    const shifts = [shift('2027-08-31', ['旧 季']), shift('2027-09-01', ['新 季'])];

    const before = build(shifts, scheduleToday(new Date('2027-08-31T14:59:59Z')));
    const after = build(shifts, scheduleToday(new Date('2027-08-31T15:00:00Z')));

    expect(before).toMatchObject({ seasonStartYear: 2026, lastDate: '2027-08-31' });
    expect(after).toMatchObject({ seasonStartYear: 2027, firstDate: '2027-09-01' });
  });

  it('過去日・曜日・祝日・週の区切りを判定する', () => {
    const rows = build([shift('2027-01-07', ['a b']), shift('2027-01-11', ['a b'])])?.months[0]
      ?.rows;

    expect(rows?.map((row) => [row.dateLabel, row.isPast, row.dayColor, row.isWeekStart])).toEqual([
      ['7（木）', true, undefined, false],
      ['8（金）', false, undefined, false],
      ['9（土）', false, 'blue', false],
      ['10（日）', false, 'red', false],
      ['11（月・祝）', false, 'red', true],
    ]);
  });

  it('種別と担当者は入力の順を保つ', () => {
    const sheet = build([
      shift('2027-01-08', ['佐藤 健二', '佐藤 健一'], { type: 'バッジテスト' }),
      shift('2027-01-08', ['伊集院 美沙子']),
    ]);

    expect(sheet?.months[0]?.rows[0]?.groups).toEqual([
      { shiftTypeName: 'バッジテスト', instructorNames: ['佐藤 健二', '佐藤 健一'] },
      { shiftTypeName: '一般', instructorNames: ['伊集院 美沙子'] },
    ]);
  });
});

describe('renderPostingHtml', () => {
  const shifts = [
    shift('2026-12-21', ['佐藤 健一', '佐藤 健二']),
    shift('2027-02-28', ['佐藤 健一']),
  ];

  it('見出し・期間・作成日・人数を載せ、同じ入力から同じ HTML を返す', () => {
    const sheet = build(shifts);
    if (sheet === null) throw new Error('sheet');
    const html = renderPostingHtml(sheet);

    expect(html).toContain('<h1>スキー部門 掲示用シフト表</h1>');
    expect(html).toContain('26-27シーズン');
    expect(html).toContain('公開済みの割当 12/21〜2/28');
    expect(html).toContain('作成日 2027/1/8');
    expect(html).toContain(
      '<strong>一般 (2)</strong> <span>佐藤 健一</span> <span>佐藤 健二</span>',
    );
    expect(html).not.toMatch(/(src|href)=|url\(|@import/);
    expect(renderPostingHtml(sheet)).toBe(html);
  });

  it('種別名と担当者名の HTML 特殊文字をエスケープする', () => {
    const sheet = build([shift('2027-01-08', [`<img> & "a" 'b'`], { type: '</script><b>' })]);
    if (sheet === null) throw new Error('sheet');
    const html = renderPostingHtml(sheet);

    expect(html).toContain('<span>&lt;img&gt; &amp; &quot;a&quot; &#39;b&#39;</span>');
    expect(html).toContain('<strong>&lt;/script&gt;&lt;b&gt; (1)</strong>');
    expect(html).not.toContain('<img>');
  });
});

describe('buildPostingDocuments', () => {
  it('割当のある部門だけを部門の定義順で返す', () => {
    const both = buildPostingDocuments(
      [
        shift('2027-01-08', ['a b'], { code: 'snowboard' }),
        shift('2027-01-09', ['c d'], { code: 'ski' }),
      ],
      '2027-01-08',
    );
    const one = buildPostingDocuments(
      [shift('2027-01-08', ['a b'], { code: 'snowboard' })],
      '2027-01-08',
    );

    expect(both.map((document) => document.departmentCode)).toEqual(['ski', 'snowboard']);
    expect(one).toMatchObject([
      { departmentCode: 'snowboard', seasonStartYear: 2026, createdDate: '2027-01-08' },
    ]);
    expect(buildPostingDocuments([], '2027-01-08')).toEqual([]);
  });
});
