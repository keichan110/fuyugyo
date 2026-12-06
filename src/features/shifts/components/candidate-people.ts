import type { AutoAssignContext } from '../schema';
import type { DayAssignments } from './calendar-events';

/**
 * 表示中の種別に関わる人物（ID → 表示名）を、挿入順を保ったまま集める。
 * 先に指定種別の有資格候補（未配置も含む）をコンテキスト順で入れ、
 * 続けて当月の配置者を日付 Map の反復順・各日の配置順で補う。
 * 既に入っている ID は挿入位置を保ち、表示名だけを配置側の値で上書きする。
 * コンテキスト未取得なら配置者のみを返す。
 */
export function candidatePeople({
  context,
  shiftTypeId,
  assignmentsByDay,
  nameById,
}: {
  context: AutoAssignContext | undefined;
  shiftTypeId: string;
  assignmentsByDay: DayAssignments;
  /** 指定すると、配置者の表示名をこの対応表の値で優先する（候補側には適用しない）。 */
  nameById?: ReadonlyMap<string, string>;
}): Map<string, string> {
  const eligible = new Set(
    context?.frames.find((frame) => frame.shiftTypeId === shiftTypeId)?.eligibleInstructorIds,
  );
  const people = new Map<string, string>(
    context?.instructors
      .filter((person) => eligible.has(person.id))
      .map((person) => [person.id, person.displayName]),
  );
  for (const assigned of assignmentsByDay.values()) {
    for (const person of assigned) people.set(person.id, nameById?.get(person.id) ?? person.name);
  }
  return people;
}

/** 人物を名前の日本語順に並べる。同名は渡された（挿入）順を保つ。 */
export function sortPeopleByName(people: ReadonlyMap<string, string>): Array<[string, string]> {
  return [...people].sort(([, a], [, b]) => a.localeCompare(b, 'ja'));
}
