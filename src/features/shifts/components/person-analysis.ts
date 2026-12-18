import type { Availability } from '@/features/availabilities/schema';

import type { WorkEntry } from '../workload';

/** 月間カレンダーの1日分。配置済み・勤務可・表示中の日は重なりうるため、それぞれ独立した旗で持つ。 */
export type PersonCalendarDay = {
  date: string;
  /** 日の数字（1〜31） */
  dayOfMonth: number;
  /** 全部門・全種別で、未保存の編集を含めて配置されている日 */
  assigned: boolean;
  /** 勤務希望が「勤務可」の日 */
  available: boolean;
  /** 日の画面で表示している日 */
  selected: boolean;
};

/**
 * 人別分析の月間カレンダーを組み立てる。
 * 配置済みは別部門・別種別の配置も含める（カレンダー上は勤務日として扱うため）。
 * @param params.days - 表示月の日付（昇順）
 * @param params.monthWork - その人の当月の勤務（未保存の編集を含む現在案）
 * @param params.availabilities - 勤務希望。他人の分が混ざっていてもよい
 * @param params.instructorId - 対象の人
 * @param params.selectedDate - 日の画面で表示している日
 */
export function buildPersonCalendar(params: {
  days: readonly string[];
  monthWork: ReadonlyMap<string, WorkEntry[]>;
  availabilities: readonly Availability[];
  instructorId: string;
  selectedDate: string;
}): PersonCalendarDay[] {
  const availableDates = new Set(
    params.availabilities
      .filter((item) => item.instructorId === params.instructorId && item.type === 'AVAILABLE')
      .map((item) => item.date),
  );
  return params.days.map((date) => ({
    date,
    dayOfMonth: Number(date.slice(8)),
    assigned: (params.monthWork.get(date)?.length ?? 0) > 0,
    available: availableDates.has(date),
    selected: date === params.selectedDate,
  }));
}

/** 人別分析の下部ボタンの状態。 */
export type PersonAssignmentAction =
  | { kind: 'assign' | 'remove'; disabledReason: null }
  | { kind: 'assign' | 'remove'; disabledReason: string };

/**
 * 表示中の枠（日 × 部門 × 勤務種別）に対する配置・解除の操作を決める。
 * 別部門・別種別だけに配置されている場合は、この枠へは未配置として「配置する」を出す。
 * 無効の条件は候補者の選択と同じで、公開済み・同日の競合・勤務不可（未配置のときのみ）。
 * @param params.assignedInSlot - この枠に既に配置されているか（未保存を含む）
 * @param params.published - この枠が公開済みか
 * @param params.conflictLabel - 同日の別枠への配置があるときの表示ラベル
 * @param params.unavailable - 勤務希望が「勤務不可」か
 * @param params.busy - 自動配置の実行中など、編集を止めるべき状態か
 */
export function personAssignmentAction(params: {
  assignedInSlot: boolean;
  published: boolean;
  conflictLabel: string | undefined;
  unavailable: boolean;
  busy: boolean;
}): PersonAssignmentAction {
  const kind = params.assignedInSlot ? 'remove' : 'assign';
  if (params.published) {
    return {
      kind,
      disabledReason: '公開済みのため編集できません。変更するには公開を取り消してください。',
    };
  }
  if (params.busy) return { kind, disabledReason: '自動配置の実行中は編集できません。' };
  if (!params.assignedInSlot && params.conflictLabel !== undefined) {
    return {
      kind,
      disabledReason: `同日に配置済みのため配置できません（${params.conflictLabel}）。`,
    };
  }
  if (!params.assignedInSlot && params.unavailable) {
    return { kind, disabledReason: '勤務不可の申告があるため配置できません。' };
  }
  return { kind, disabledReason: null };
}
