import { expect, it } from 'vitest';

import {
  captureEditVersion,
  stageAssignment,
} from '../src/features/shifts/components/edit-version';

it('空枠からの編集開始後に他者の枠を取得しても、枠なしの初期状態を保持する', () => {
  const pending = captureEditVersion(undefined, undefined);
  expect(captureEditVersion(pending, { id: 'someone-else', revision: 0 })).toEqual({
    expectedRevision: null,
    expectedShiftId: null,
  });
});

it('編集中に再取得しても編集開始時のIDと更新世代を保持する', () => {
  const pending = captureEditVersion(undefined, { id: 'original', revision: 2 });
  expect(captureEditVersion(pending, { id: 'recreated', revision: 0 })).toEqual({
    expectedRevision: 2,
    expectedShiftId: 'original',
  });
});

it('空枠への配置を解除すると、その枠だけ未保存の変更から外す', () => {
  const saved = new Map();
  const first = stageAssignment(
    new Map(),
    'first',
    { instructorIds: ['a'], description: '' },
    saved,
  );
  const both = stageAssignment(first, 'second', { instructorIds: [], description: '備考' }, saved);
  const reverted = stageAssignment(both, 'first', { instructorIds: [], description: '' }, saved);
  expect([...reverted.keys()]).toEqual(['second']);
  expect(both.size).toBe(2);
});

it('同じ配置でも備考に差がある枠は未保存の変更に残す', () => {
  const saved = new Map([
    [
      'day',
      {
        id: 'shift',
        revision: 2,
        assignedInstructors: [{ id: 'a' }, { id: 'b' }],
        description: null,
      },
    ],
  ]);
  const value = { instructorIds: ['b', 'a'], description: '備考' };
  const changed = stageAssignment(new Map(), 'day', value, saved);
  expect(changed.get('day')).toMatchObject({ expectedShiftId: 'shift', expectedRevision: 2 });
  expect(stageAssignment(changed, 'day', { ...value, description: '' }, saved).size).toBe(0);
});
