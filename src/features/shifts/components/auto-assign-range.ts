import type { ShiftViewItem } from '../schema';
import type { StagedCell } from './shift-manager-types';

/** 期間指定を適用できない理由。empty は未入力、outside は表示月外、reversed は開始日が終了日より後。 */
export type DateRangeProblem = 'empty' | 'outside' | 'reversed';

/** 期間選択の結果。適用できない場合は problem、できる場合は対象日と必要人数未設定の日数を返す。 */
export type AutoAssignRangePlan =
  { problem: DateRangeProblem } | { problem: null; dates: string[]; unsetCount: number };

/** 期間入力の検証メッセージ。 */
export const DATE_RANGE_PROBLEM_MESSAGES: Record<DateRangeProblem, string> = {
  empty: '開始日と終了日を入力してください',
  outside: '表示中の月の日付を入力してください',
  reversed: '終了日は開始日以降にしてください',
};

/**
 * 開始日・終了日（YYYY-MM-DD）が表示月の日として有効か検証する。
 * 空欄・月外・逆順のいずれかなら理由を返し、問題なければ null。
 */
export function validateDateRange(
  start: string,
  end: string,
  days: readonly string[],
): DateRangeProblem | null {
  if (start === '' || end === '') return 'empty';
  if (!days.includes(start) || !days.includes(end)) return 'outside';
  if (start > end) return 'reversed';
  return null;
}

/**
 * 期間（両端を含む）から自動割当の対象日を求める。
 * 選べる日（isSelectable）のうち、配置・備考がある日（hasContent）は一括選択から外す。
 * 期間内で必要人数が未設定の日数（isUnset）も併せて数える。
 */
export function planAutoAssignRange({
  start,
  end,
  days,
  isSelectable,
  isUnset,
  hasContent,
}: {
  start: string;
  end: string;
  days: readonly string[];
  isSelectable: (date: string) => boolean;
  isUnset: (date: string) => boolean;
  hasContent: (date: string) => boolean;
}): AutoAssignRangePlan {
  const problem = validateDateRange(start, end, days);
  if (problem) return { problem };
  // YYYY-MM-DD は文字列比較で日付順になる
  const inRange = days.filter((date) => date >= start && date <= end);
  return {
    problem: null,
    dates: inRange.filter((date) => isSelectable(date) && !hasContent(date)),
    unsetCount: inRange.filter(isUnset).length,
  };
}

/**
 * セルに画面上の配置または備考があるか。
 * 未保存の編集があればそれを正とし（配置を空に戻した場合は「なし」）、なければ保存済みの枠を見る。
 */
export function cellHasPlacementOrNote(
  staged: Pick<StagedCell, 'instructorIds' | 'description'> | undefined,
  saved: Pick<ShiftViewItem, 'assignedInstructors' | 'description'> | undefined,
): boolean {
  if (staged) return staged.instructorIds.length > 0 || staged.description.trim() !== '';
  if (!saved) return false;
  return saved.assignedInstructors.length > 0 || (saved.description ?? '').trim() !== '';
}
