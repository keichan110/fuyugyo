import type { AutoAssignProposal, ShiftViewItem } from '../schema';
import type { ShiftManagerSelection } from './shift-manager-selection';

export type SelectedCell = ShiftManagerSelection;

/** 月次まとめ登録のステージ状態（cellKey → 変更内容） */
export type StagedCell = {
  instructorIds: string[];
  description: string;
  expectedRevision?: number | null;
  expectedShiftId?: string | null;
};

/** 公開トグルのステージ状態（保存済みから切り替えた枠だけを持つ） */
export type StagedPublication = {
  status: ShiftViewItem['status'];
  expectedRevision?: number | null;
  expectedShiftId?: string | null;
};

/** cellKey → 公開トグルの未保存の切り替え */
export type StagedPublications = ReadonlyMap<string, StagedPublication>;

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
