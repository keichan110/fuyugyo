import { describe, expect, it } from 'vitest';

import { candidatePeople, sortPeopleByName } from '@/features/shifts/components/candidate-people';
import type { AutoAssignContext } from '@/features/shifts/schema';

const instructor = (id: string, displayName: string) => ({
  id,
  displayName,
  certificationIds: [],
  availabilityStatus: 'SUBMITTED' as const,
});

const context: AutoAssignContext = {
  departmentCode: 'ski',
  period: { from: '2026-01-01', to: '2026-01-31' },
  instructors: [instructor('c', 'ウ'), instructor('a', 'ア'), instructor('x', '対象外')],
  frames: [
    { shiftTypeId: 'lesson', certificationTiers: [], eligibleInstructorIds: ['c', 'a'] },
    { shiftTypeId: 'other', certificationTiers: [], eligibleInstructorIds: ['x'] },
  ],
  availabilities: [],
  existingAssignments: [],
  publishedSlots: [],
  requiredSlots: [],
  staffedSlots: [],
  departmentWorkDays: [],
};

describe('candidatePeople', () => {
  it('有資格候補をコンテキスト順に置き、配置者を日付・配置順で補う', () => {
    const people = candidatePeople({
      context,
      shiftTypeId: 'lesson',
      assignmentsByDay: new Map([
        ['2026-01-02', [{ id: 'z', name: 'ゼ' }]],
        ['2026-01-01', [{ id: 'y', name: 'ヤ' }]],
      ]),
    });
    expect([...people]).toEqual([
      ['c', 'ウ'],
      ['a', 'ア'],
      ['z', 'ゼ'],
      ['y', 'ヤ'],
    ]);
  });

  it('候補と重複する配置者は挿入位置を保ち、名前を配置側で上書きする', () => {
    const people = candidatePeople({
      context,
      shiftTypeId: 'lesson',
      assignmentsByDay: new Map([['2026-01-01', [{ id: 'a', name: '配置名' }]]]),
    });
    expect([...people]).toEqual([
      ['c', 'ウ'],
      ['a', '配置名'],
    ]);
  });

  it('nameById は配置者だけに優先し、候補の名前は変えない', () => {
    const people = candidatePeople({
      context,
      shiftTypeId: 'lesson',
      assignmentsByDay: new Map([['2026-01-01', [{ id: 'y', name: 'ヤ' }]]]),
      nameById: new Map([
        ['y', '登録名'],
        ['c', '無視される'],
      ]),
    });
    expect(people.get('y')).toBe('登録名');
    expect(people.get('c')).toBe('ウ');
  });

  it('コンテキスト未取得なら配置者のみを返す', () => {
    const people = candidatePeople({
      context: undefined,
      shiftTypeId: 'lesson',
      assignmentsByDay: new Map([['2026-01-01', [{ id: 'y', name: 'ヤ' }]]]),
    });
    expect([...people]).toEqual([['y', 'ヤ']]);
  });
});

describe('sortPeopleByName', () => {
  it('日本語の名前順に並べ、同名は挿入順を保つ', () => {
    const sorted = sortPeopleByName(
      new Map([
        ['1', 'ウ'],
        ['2', 'ア'],
        ['3', 'ウ'],
      ]),
    );
    expect(sorted.map(([id]) => id)).toEqual(['2', '1', '3']);
  });
});
