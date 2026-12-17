import { describe, expect, it } from 'vitest';

import {
  applyAutoAssignProposals,
  contextWithCurrentSlots,
  contextWithStagedAssignments,
  excludePublishedProposals,
} from '@/features/shifts/components/auto-assign-stage';

import { solveAutoAssignments } from '../src/features/shifts/auto-assign-solver';
import { listOperatingDays } from '../src/features/shifts/operating-streaks';

describe('applyAutoAssignProposals', () => {
  it('対象日の既存ステージを白紙にして提案で置き換える', () => {
    const result = applyAutoAssignProposals({
      stagedCells: new Map([
        ['2026-01-10:lesson', { instructorIds: ['old'], description: '保持しない' }],
        ['2026-01-11:lesson', { instructorIds: ['other'], description: '対象外' }],
      ]),
      proposals: [
        {
          date: '2026-01-10',
          shiftTypeId: 'lesson',
          instructorIds: ['a', 'b'],
          shortage: { count: 0, reasons: [] },
        },
      ],
    });

    expect(result).toEqual(
      new Map([
        ['2026-01-10:lesson', { instructorIds: ['a', 'b'], description: '' }],
        ['2026-01-11:lesson', { instructorIds: ['other'], description: '対象外' }],
      ]),
    );
  });
});

describe('excludePublishedProposals', () => {
  it('空枠・下書きの提案は残し、公開済みだけを除いて順序を保つ', () => {
    const proposal = (date: string) => ({
      date,
      shiftTypeId: 'lesson',
      instructorIds: [],
      shortage: { count: 0, reasons: [] },
    });
    const result = excludePublishedProposals(
      [proposal('2026-01-12'), proposal('2026-01-11'), proposal('2026-01-10')],
      new Map([
        ['2026-01-10:lesson', { status: 'DRAFT' as const }],
        ['2026-01-11:lesson', { status: 'PUBLISHED' as const }],
      ]),
    );
    expect(result.map((item) => item.date)).toEqual(['2026-01-12', '2026-01-10']);
  });
});

describe('自動割当の確認と未保存編集', () => {
  it('要確認の理由を保存可能な備考へ残す', () => {
    const result = applyAutoAssignProposals({
      stagedCells: new Map(),
      proposals: [
        {
          date: '2026-01-10',
          shiftTypeId: 'lesson',
          instructorIds: ['a'],
          shortage: { count: 0, reasons: [] },
          reviewReasons: ['認定指導員のみの構成', '要調整の勤務: A'],
        },
      ],
    });
    expect(result.get('2026-01-10:lesson')?.description).toBe(
      '要確認: 認定指導員のみの構成\n要確認: 要調整の勤務: A',
    );
  });

  it('当該部門の編集だけを置換し、削除と新規勤務も判断に含める', () => {
    const result = contextWithStagedAssignments(
      {
        departmentCode: 'ski',
        period: { from: '2026-01-01', to: '2026-01-31' },
        instructors: [],
        frames: [],
        availabilities: [],
        publishedSlots: [],
        requiredSlots: [],
        staffedSlots: [],
        departmentWorkDays: [],
        existingAssignments: [
          {
            date: '2026-01-10',
            departmentCode: 'ski',
            shiftTypeId: 'lesson',
            instructorIds: ['old'],
          },
          {
            date: '2026-01-10',
            departmentCode: 'snowboard',
            shiftTypeId: 'lesson',
            instructorIds: ['other'],
          },
        ],
      },
      new Map([
        ['2026-01-10:lesson', { instructorIds: [], description: '' }],
        ['2026-01-11:lesson', { instructorIds: ['new'], description: '' }],
      ]),
    );
    expect(result.existingAssignments).toEqual([
      {
        date: '2026-01-10',
        departmentCode: 'snowboard',
        shiftTypeId: 'lesson',
        instructorIds: ['other'],
      },
      { date: '2026-01-10', departmentCode: 'ski', shiftTypeId: 'lesson', instructorIds: [] },
      { date: '2026-01-11', departmentCode: 'ski', shiftTypeId: 'lesson', instructorIds: ['new'] },
    ]);
  });
});

it.each([true, false])('未保存の別枠への追加・削除を重複判定に反映する（追加=%s）', (added) => {
  const context = contextWithStagedAssignments(
    {
      departmentCode: 'ski',
      period: { from: '2026-01-01', to: '2026-01-31' },
      instructors: [
        { id: 'a', displayName: 'A', certificationIds: ['upper'], availabilityStatus: 'SUBMITTED' },
      ],
      frames: [
        {
          shiftTypeId: 'lesson',
          certificationTiers: [{ certificationId: 'upper', tierRank: 1, shortName: '上' }],
          eligibleInstructorIds: ['a'],
        },
      ],
      availabilities: [],
      publishedSlots: [],
      requiredSlots: [],
      staffedSlots: [],
      departmentWorkDays: [],
      existingAssignments: added
        ? []
        : [
            {
              date: '2026-01-10',
              departmentCode: 'ski',
              shiftTypeId: 'other',
              instructorIds: ['a'],
            },
          ],
    },
    new Map([['2026-01-10:other', { instructorIds: added ? ['a'] : [], description: '' }]]),
  );
  const proposal = solveAutoAssignments(
    context,
    {
      shiftTypeId: 'lesson',
      targetDates: ['2026-01-10'],
      requiredCountByDate: { '2026-01-10': 1 },
    },
    1,
  ).proposals[0];
  expect(proposal?.instructorIds).toEqual(added ? [] : ['a']);
  expect(proposal?.shortage.count).toBe(added ? 1 : 0);
});

describe('稼働日の判定に使う枠の現在案', () => {
  const slot = (date: string) => ({ date, shiftTypeId: 'lesson' });
  const context = {
    departmentCode: 'ski' as const,
    period: { from: '2026-01-01', to: '2026-01-31' },
    instructors: [],
    frames: [],
    availabilities: [],
    existingAssignments: [],
    publishedSlots: [],
    // 表示月の値は画面の月データで置き換えるので、古い内容が残らないことも確かめる。
    requiredSlots: [slot('2025-12-27'), slot('2026-01-20')],
    staffedSlots: [slot('2025-12-28'), slot('2026-01-21')],
    departmentWorkDays: [],
  };
  const operatingDays = (
    stagedCells: Parameters<typeof contextWithCurrentSlots>[1]['stagedCells'],
    stagedRequirements: Parameters<typeof contextWithCurrentSlots>[1]['stagedRequirements'],
  ) =>
    listOperatingDays(
      contextWithCurrentSlots(context, {
        month: '2026-01',
        savedShifts: [
          { ...slot('2026-01-03'), assignedCount: 1 },
          // 備考だけの枠は稼働日にしない
          { ...slot('2026-01-04'), assignedCount: 0 },
        ],
        savedRequirements: new Map([
          ['2026-01-10:lesson', 2],
          ['2026-01-11:lesson', 0],
        ]),
        stagedCells,
        stagedRequirements,
      }),
    );

  it('他の月はコンテキスト、表示月は保存済みの配置と必要人数を使う', () => {
    expect(operatingDays(new Map(), new Map())).toEqual([
      '2025-12-27',
      '2025-12-28',
      '2026-01-03',
      '2026-01-10',
    ]);
  });

  it('未保存の配置と必要人数の追加を反映する', () => {
    expect(
      operatingDays(
        new Map([['2026-01-05:lesson', { instructorIds: ['a'], description: '' }]]),
        new Map([['2026-01-06:lesson', { requiredCount: 1 }]]),
      ),
    ).toEqual(['2025-12-27', '2025-12-28', '2026-01-03', '2026-01-05', '2026-01-06', '2026-01-10']);
  });

  it('未保存の配置解除と、必要人数の0名化・未設定化を反映する', () => {
    const cleared = new Map([['2026-01-03:lesson', { instructorIds: [], description: '備考' }]]);
    for (const requiredCount of [0, null]) {
      expect(operatingDays(cleared, new Map([['2026-01-10:lesson', { requiredCount }]]))).toEqual([
        '2025-12-27',
        '2025-12-28',
      ]);
    }
  });
});
