import { describe, expect, it } from 'vitest';

import {
  buildPublicationInputs,
  effectiveStatusByCell,
  stagePublication,
} from '../src/features/shifts/components/publication-stage';
import type { StagedPublication } from '../src/features/shifts/components/shift-manager-types';
import type { ShiftViewItem } from '../src/features/shifts/schema';

const day = '2027-01-10';
const key = `${day}:lesson`;

function shift(status: ShiftViewItem['status']): ShiftViewItem {
  return {
    id: 'shift',
    date: day,
    status,
    revision: 3,
    requiredCount: 2,
    description: null,
    department: { code: 'ski', name: 'スキー' },
    shiftType: { id: 'lesson', name: '講習' },
    assignedInstructors: [{ id: 'a', displayName: 'A' }],
  };
}

const none = new Map<string, StagedPublication>();

describe('公開トグルのドラフト', () => {
  it('切り替えると確認した版を持ち、保存済みの状態へ戻すと未保存から外す', () => {
    const off = stagePublication({
      previous: none,
      key,
      status: 'DRAFT',
      saved: shift('PUBLISHED'),
      draft: undefined,
    });
    expect(off.get(key)).toEqual({
      status: 'DRAFT',
      expectedRevision: 3,
      expectedShiftId: 'shift',
    });
    expect(
      stagePublication({
        previous: off,
        key,
        status: 'PUBLISHED',
        saved: shift('PUBLISHED'),
        draft: undefined,
      }).size,
    ).toBe(0);
  });

  it('枠がない日は下書き扱いで、配置ドラフトの版を引き継ぐ', () => {
    const on = stagePublication({
      previous: none,
      key,
      status: 'PUBLISHED',
      saved: undefined,
      draft: { expectedRevision: null, expectedShiftId: null },
    });
    expect(on.get(key)).toEqual({
      status: 'PUBLISHED',
      expectedRevision: null,
      expectedShiftId: null,
    });
  });

  it('手元の切り替えを保存済みの状態より優先する', () => {
    const result = effectiveStatusByCell(
      new Map([[key, shift('PUBLISHED')]]),
      new Map([[key, { status: 'DRAFT' }]]),
    );
    expect(result.get(key)?.status).toBe('DRAFT');
  });
});

describe('保存する公開状態の指定', () => {
  const shiftByCell = new Map([[key, shift('PUBLISHED')]]);

  it('公開中の配置か必要人数を変える枠には公開を明示する', () => {
    const changed = {
      instructorIds: ['b'],
      description: '',
      expectedRevision: 3,
      expectedShiftId: 'shift',
    };
    expect(
      buildPublicationInputs({
        stagedPublications: none,
        stagedCells: new Map([[key, changed]]),
        stagedRequirements: new Map(),
        shiftByCell,
      }),
    ).toEqual([
      {
        date: day,
        shiftTypeId: 'lesson',
        status: 'PUBLISHED',
        expectedRevision: 3,
        expectedShiftId: 'shift',
      },
    ]);
    expect(
      buildPublicationInputs({
        stagedPublications: none,
        stagedCells: new Map(),
        stagedRequirements: new Map([[key, { requiredCount: 1 }]]),
        shiftByCell,
      }).map((item) => item.status),
    ).toEqual(['PUBLISHED']);
  });

  it('公開中の備考だけの変更には指定を加えない', () => {
    expect(
      buildPublicationInputs({
        stagedPublications: none,
        stagedCells: new Map([[key, { instructorIds: ['a'], description: '備考' }]]),
        stagedRequirements: new Map(),
        shiftByCell,
      }),
    ).toEqual([]);
  });
});
