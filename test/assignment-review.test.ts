import { describe, expect, it } from 'vitest';

import { buildAssignmentReview } from '../src/features/shifts/components/assignment-review';
import type { AutoAssignContext } from '../src/features/shifts/schema';

const context: AutoAssignContext = {
  departmentCode: 'ski',
  period: { from: '2026-01-01', to: '2026-01-31' },
  instructors: [
    { id: 'a', displayName: '青木', certificationIds: [], availabilityStatus: 'NOT_SUBMITTED' },
  ],
  frames: [],
  availabilities: [],
  publishedSlots: [],
  requiredSlots: [],
  staffedSlots: [],
  departmentWorkDays: ['2025-12-29', '2025-12-30', '2025-12-31'].map((date) => ({
    instructorId: 'a',
    date,
  })),
  existingAssignments: ['2025-12-29', '2025-12-30', '2025-12-31'].map((date) => ({
    date,
    departmentCode: 'ski',
    shiftTypeId: 'other',
    instructorIds: ['a'],
  })),
};
const base = {
  days: ['2026-01-01'],
  departmentCode: 'ski',
  assignmentsByDay: new Map([['2026-01-01', [{ id: 'a', name: '青木' }]]]),
  savedAssignments: [
    { date: '2026-01-01', departmentCode: 'ski', shiftTypeId: 'general', instructorIds: ['b'] },
  ],
  stagedAssignments: [
    { date: '2026-01-01', departmentCode: 'ski', shiftTypeId: 'general', instructorIds: ['a'] },
  ],
  requiredByDay: new Map([['2026-01-01', 2]]),
  compositionByDay: null,
  availabilities: [
    { instructorId: 'a', date: '2026-01-01', type: 'AVOID' as const, note: '午前は相談' },
  ],
  context,
  nameById: new Map([['x', '外部']]),
  operatingDays: ['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02'],
};

describe('保存前の配置点検', () => {
  it('不足・要調整・月をまたぐ同部門の連勤を検出する', () => {
    const [day] = buildAssignmentReview(base);
    expect(day?.issues).toEqual([
      { kind: 'shortage', text: '1名不足（配置1 / 必要2名）' },
      { kind: 'availability', text: '青木：要調整（午前は相談）' },
      { kind: 'streak', text: '青木：4連勤（稼働日 12/29〜1/1）' },
    ]);
  });

  it('勤務不可の人の配置は要確認にする', () => {
    const [day] = buildAssignmentReview({
      ...base,
      availabilities: [{ instructorId: 'a', date: '2026-01-01', type: 'UNAVAILABLE', note: null }],
    });
    expect(day?.issues).toContainEqual({ kind: 'availability', text: '青木：勤務不可' });
  });

  it('手動解除で現在案の警告を解消する', () => {
    const edited = {
      ...base,
      assignmentsByDay: new Map(),
      requiredByDay: new Map([['2026-01-01', 0]]),
      stagedAssignments: [{ ...base.stagedAssignments[0]!, instructorIds: [] }],
    };
    expect(buildAssignmentReview(edited)[0]).toMatchObject({ issues: [] });
  });

  it('別部門の勤務は連勤に含めず、同じ日に複数枠へ配置されても重複計数しない', () => {
    // 別部門の勤務は departmentWorkDays に含まれないため、全部門の既存割当は数えない
    const otherContext = {
      ...context,
      departmentWorkDays: [],
      existingAssignments: context.existingAssignments.map((cell) => ({
        ...cell,
        departmentCode: 'snowboard' as const,
      })),
    };
    expect(
      buildAssignmentReview({ ...base, context: otherContext })[0]?.issues.some(
        (issue) => issue.kind === 'streak',
      ),
    ).toBe(false);
    const duplicated = {
      ...base,
      stagedAssignments: [
        ...base.stagedAssignments,
        { ...base.stagedAssignments[0]!, shiftTypeId: 'other' },
      ],
    };
    expect(
      buildAssignmentReview(duplicated)[0]?.issues.filter((issue) => issue.kind === 'streak'),
    ).toHaveLength(1);
  });

  it('平日に稼働がなければ、飛び石の勤務も稼働日の連勤になる', () => {
    const dates = ['2025-12-20', '2025-12-21', '2025-12-27'];
    const input = {
      ...base,
      context: {
        ...context,
        departmentWorkDays: dates.map((date) => ({ instructorId: 'a', date })),
      },
      operatingDays: [...dates, '2026-01-01'],
    };
    const streaks = (operatingDays: string[] | undefined) =>
      buildAssignmentReview({ ...input, operatingDays })[0]?.issues.filter(
        (issue) => issue.kind === 'streak',
      );

    expect(streaks(input.operatingDays)).toEqual([
      { kind: 'streak', text: '青木：4連勤（稼働日 12/20〜1/1）' },
    ]);
    // 本人が休んだ稼働日があれば途切れる
    expect(streaks([...dates, '2025-12-28', '2026-01-01'])).toEqual([]);
    expect(streaks(undefined)).toEqual([]);
  });

  it('表示中の種別に配置がない勤務日にも連勤を載せる', () => {
    const [day] = buildAssignmentReview({ ...base, assignmentsByDay: new Map() });
    expect(day?.issues.filter((issue) => issue.kind === 'streak')).toHaveLength(1);
  });

  it('未取得を要調整・連勤なしと判定せず、必要人数未設定は不足に含めない', () => {
    const day = buildAssignmentReview({
      ...base,
      availabilities: undefined,
      context: undefined,
      requiredByDay: new Map([['2026-01-01', null]]),
    })[0];
    expect(day?.issues).toEqual([]);
  });

  const streakTextsOf = (input: Parameters<typeof buildAssignmentReview>[0]) =>
    buildAssignmentReview(input).flatMap((day) =>
      day.issues.filter((issue) => issue.kind === 'streak').map((issue) => issue.text),
    );

  it('自動割当の候補にいない配置者も、月内の連勤を未保存の編集込みで載せる', () => {
    const dates = ['2026-01-03', '2026-01-04', '2026-01-10', '2026-01-11'];
    const cell = (date: string, instructorIds: string[]) => ({
      date,
      departmentCode: 'ski',
      shiftTypeId: 'general',
      instructorIds,
    });
    const input = {
      ...base,
      days: dates,
      context: { ...context, departmentWorkDays: [] },
      savedAssignments: dates.slice(0, 3).map((date) => cell(date, ['x'])),
      stagedAssignments: [cell('2026-01-11', ['x'])],
      operatingDays: dates,
    };

    expect(new Set(streakTextsOf(input))).toEqual(new Set(['外部：4連勤（稼働日 1/3〜1/11）']));
    // 未保存の解除は区間を切る
    expect(streakTextsOf({ ...input, stagedAssignments: [cell('2026-01-10', [])] })).toEqual([]);
  });

  it('自動割当の候補にいない配置者も、月をまたぐ連勤を載せる', () => {
    const input = {
      ...base,
      context: {
        ...context,
        departmentWorkDays: ['2025-12-29', '2025-12-30', '2025-12-31'].map((date) => ({
          instructorId: 'x',
          date,
        })),
      },
      stagedAssignments: [{ ...base.stagedAssignments[0]!, instructorIds: ['x'] }],
    };

    expect(streakTextsOf(input)).toEqual(['外部：4連勤（稼働日 12/29〜1/1）']);
  });

  it('対象外の月内編集で連勤が切れた場合も現在案に反映する', () => {
    const savedAssignments = [
      ...base.savedAssignments,
      { date: '2026-01-02', departmentCode: 'ski', shiftTypeId: 'other', instructorIds: ['a'] },
    ];
    const stagedAssignments = [
      ...base.stagedAssignments,
      { date: '2026-01-02', departmentCode: 'ski', shiftTypeId: 'other', instructorIds: [] },
    ];
    expect(
      buildAssignmentReview({ ...base, savedAssignments, stagedAssignments })[0]?.issues.find(
        (issue) => issue.kind === 'streak',
      )?.text,
    ).toContain('4連勤');
  });
});
