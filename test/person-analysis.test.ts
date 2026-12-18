import { describe, expect, it } from 'vitest';

import {
  buildPersonCalendar,
  personAssignmentAction,
} from '../src/features/shifts/components/person-analysis';
import type { WorkEntry } from '../src/features/shifts/workload';

const entry = (departmentCode: string): WorkEntry => ({
  departmentCode,
  shiftTypeId: 'type-1',
  shiftTypeName: '一般',
});

describe('人別分析の月間カレンダー', () => {
  const days = ['2026-12-01', '2026-12-02', '2026-12-03'];

  it('配置済み・勤務可・表示中の日を重ねて持つ', () => {
    const calendar = buildPersonCalendar({
      days,
      monthWork: new Map([
        ['2026-12-02', [entry('ski')]],
        ['2026-12-03', [entry('snowboard')]],
      ]),
      availabilities: [
        { instructorId: 'a', date: '2026-12-03', type: 'AVAILABLE', note: null },
        { instructorId: 'a', date: '2026-12-01', type: 'AVOID', note: null },
        { instructorId: 'b', date: '2026-12-02', type: 'AVAILABLE', note: null },
      ],
      instructorId: 'a',
      selectedDate: '2026-12-03',
    });
    expect(
      calendar.map(({ assigned, available, selected }) => ({ assigned, available, selected })),
    ).toEqual([
      { assigned: false, available: false, selected: false },
      { assigned: true, available: false, selected: false },
      { assigned: true, available: true, selected: true },
    ]);
  });
});

describe('人別分析の配置・解除ボタン', () => {
  const base = {
    assignedInSlot: false,
    published: false,
    conflictLabel: undefined,
    unavailable: false,
    busy: false,
  };

  it('別枠だけに配置されている人は、この枠へは配置する', () => {
    expect(personAssignmentAction(base)).toEqual({ kind: 'assign', disabledReason: null });
  });

  it('この枠に配置済みなら解除でき、競合や勤務不可の影響を受けない', () => {
    expect(
      personAssignmentAction({
        ...base,
        assignedInSlot: true,
        conflictLabel: 'スキー / 午後',
        unavailable: true,
      }),
    ).toEqual({ kind: 'remove', disabledReason: null });
  });

  it.each([
    ['公開済み', { published: true }],
    ['実行中', { busy: true }],
    ['同日の競合', { conflictLabel: 'スキー / 午後' }],
    ['勤務不可', { unavailable: true }],
  ])('%sの枠へは配置できない', (_name, override) => {
    expect(personAssignmentAction({ ...base, ...override }).disabledReason).not.toBeNull();
  });
});
