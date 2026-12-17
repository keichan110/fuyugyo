import type { AutoAssignSlot } from '../../src/features/shifts/schema';

/** 期間の全日を稼働日にする枠を作る。稼働日連勤が暦日の連勤と一致する前提で使う。 */
export function everyDay(from: string, to: string): AutoAssignSlot[] {
  const slots: AutoAssignSlot[] = [];
  const end = Date.parse(to);
  for (let time = Date.parse(from); time <= end; time += 86_400_000) {
    slots.push({ date: new Date(time).toISOString().slice(0, 10), shiftTypeId: 'operating' });
  }
  return slots;
}
