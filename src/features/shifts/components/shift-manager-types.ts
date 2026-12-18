import type { AutoAssignProposal } from '../schema';
import type { ShiftManagerSelection } from './shift-manager-selection';

export type SelectedCell = ShiftManagerSelection;

/** 月次まとめ登録のステージ状態（cellKey → 変更内容） */
export type StagedCell = {
  instructorIds: string[];
  description: string;
  expectedRevision?: number | null;
  expectedShiftId?: string | null;
};

/** 対象月・勤務種別の変更をユーザー承認で確定するための保留アクション */
export type PendingNavigation =
  | {
      type: 'month';
      nextMonth: string;
      /** 月の切り替えと同時に選択する日（スマホの日の画面で月をまたぐ移動に使う）。 */
      selectedDate?: string;
      /** 切り替えが確定したときだけ呼ぶ。URL など画面外の状態を揃えるために使う。 */
      onApplied?: () => void;
    }
  | { type: 'shiftType'; nextShiftTypeId: string };

export type ShortageByCell = Map<string, AutoAssignProposal['shortage']>;
