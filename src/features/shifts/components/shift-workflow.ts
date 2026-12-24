import type { ShiftViewItem } from '../schema';
import { deriveStaffingStatus, type StaffingStatus } from '../staffing';
import type { StagedRequirements } from './requirement-stage';
import type { StagedCell, StagedPublications } from './shift-manager-types';
import { cellKey } from './shift-manager-utils';

/**
 * 状況エリアの各ステップの固定説明文。
 * マニュアルなど画面外の文書からも同じ文言を参照できるよう、1か所にまとめる。
 */
export const SHIFT_WORKFLOW_DESCRIPTIONS = {
  collect:
    'メンバーに勤務できる日を入力してもらいます。締切の3日前と前日に、未回答の人へアプリ内でお知らせします。締切後の未入力は勤務可として扱います。',
  assign:
    'まず必要人数を決め、自動配置で配置案を作ります。日付をタップすると1日ずつ調整できます。変更は「下書きを保存」するまでメンバーには見えません。',
  publish:
    '月初から順に公開します。公開した日はメンバーに表示され、配置が確定します。配置が揃っていない日の手前までを公開できる範囲として案内します。募集の締切前に公開すると警告が出ます。',
} as const;

/** 日付（YYYY-MM-DD）を M/D 形式にする（例: `2027-01-10` → `1/10`）。 */
export function formatMonthDay(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 充足とみなす区分か。必要人数0の日（NOT_PLANNED）も充足に含める。 */
function isStaffingFulfilled(status: StaffingStatus): boolean {
  return status === 'FILLED' || status === 'NOT_PLANNED';
}

/** 表示中の必要人数・配置人数から数えた、配置の日数。 */
export type StaffingDayCounts = { fulfilled: number; short: number; unset: number };

/**
 * 日ごとの充足状況を、充足・不足・必要人数未設定の日数に集計する。
 * @param days - 対象月の全日付
 * @param requiredByDay - 日 → 必要人数（未設定は null）
 * @param assignmentsByDay - 日 → 配置されている人
 */
export function countStaffingDays(
  days: readonly string[],
  requiredByDay: ReadonlyMap<string, number | null>,
  assignmentsByDay: ReadonlyMap<string, readonly unknown[]>,
): StaffingDayCounts {
  const counts: StaffingDayCounts = { fulfilled: 0, short: 0, unset: 0 };
  for (const date of days) {
    const status = deriveStaffingStatus(
      requiredByDay.get(date) ?? null,
      assignmentsByDay.get(date)?.length ?? 0,
    );
    if (status === 'SHORT') counts.short += 1;
    else if (status === 'UNSET') counts.unset += 1;
    else counts.fulfilled += 1;
  }
  return counts;
}

/** 保存済みの状態で見た、1日分の公開状況と充足状況。 */
export type PublicationDay = { date: string; published: boolean; staffing: StaffingStatus };

/**
 * 保存済みのシフトと必要人数から、日ごとの公開状況と充足状況を作る。
 * 未保存の変更は反映しない（状況の集計は保存済みデータを使うため）。
 */
export function buildPublicationDays({
  days,
  shiftTypeId,
  shiftByCell,
  savedRequirements,
}: {
  days: readonly string[];
  shiftTypeId: string;
  shiftByCell: ReadonlyMap<string, ShiftViewItem>;
  savedRequirements: ReadonlyMap<string, number>;
}): PublicationDay[] {
  return days.map((date) => {
    const key = cellKey(date, shiftTypeId);
    const shift = shiftByCell.get(key);
    return {
      date,
      published: shift?.status === 'PUBLISHED',
      staffing: deriveStaffingStatus(
        savedRequirements.get(key) ?? null,
        shift?.assignedInstructors.length ?? 0,
      ),
    };
  });
}

/**
 * 公開できる範囲の最終日を返す。
 * 最初の未公開日から、充足している日が続く最後の日までが範囲になる。
 * 最初の未公開日が不足・未設定、または全日公開済みなら null。
 * 未公開日の間に公開済みの日があっても、最初の未公開日から順に調べる。
 * @param days - 日付昇順の公開状況
 */
export function findPublishableThrough(days: readonly PublicationDay[]): string | null {
  const start = days.findIndex((day) => !day.published);
  if (start === -1) return null;
  let through: string | null = null;
  for (const day of days.slice(start)) {
    if (!isStaffingFulfilled(day.staffing)) break;
    through = day.date;
  }
  return through;
}

/** 公開の進み具合。 */
export type PublicationProgress = {
  /** 保存済みで公開中の実日数 */
  publishedCount: number;
  /** 公開済みの最後の日。公開済みの日がなければ null */
  lastPublishedDate: string | null;
  /** 公開できる範囲の最終日。範囲がなければ null */
  publishableThrough: string | null;
  /** 表示月の全日が公開済み */
  allPublished: boolean;
};

/** 日ごとの公開状況から、公開済みの日数と公開できる範囲をまとめる。 */
export function summarizePublicationProgress(days: readonly PublicationDay[]): PublicationProgress {
  const published = days.filter((day) => day.published);
  return {
    publishedCount: published.length,
    lastPublishedDate: published.at(-1)?.date ?? null,
    publishableThrough: findPublishableThrough(days),
    allPublished: days.length > 0 && published.length === days.length,
  };
}

/** 公開ステップの「いまの状況」。未保存の変更があるときは保存を促す。 */
export function describePublicationProgress(
  progress: PublicationProgress,
  hasUnsaved: boolean,
): string {
  if (hasUnsaved) return '未保存の変更があります。保存すると公開範囲を変更できます';
  if (progress.allPublished) return 'すべて公開済みです';
  const published =
    progress.lastPublishedDate === null
      ? 'まだ公開していません'
      : `${formatMonthDay(progress.lastPublishedDate)} まで公開済み`;
  const publishable =
    progress.publishableThrough === null
      ? '次の日の配置が揃うと公開できます'
      : `${formatMonthDay(progress.publishableThrough)} まで公開できます`;
  return `${published}・${publishable}`;
}

/** 表示月・種別に、未保存の配置・必要人数・公開状態の変更があるか。 */
export function hasUnsavedMonthChanges(
  days: readonly string[],
  shiftTypeId: string,
  stagedCells: ReadonlyMap<string, StagedCell>,
  stagedRequirements: StagedRequirements,
  stagedPublications: StagedPublications,
): boolean {
  return days.some(
    (date) =>
      stagedCells.has(cellKey(date, shiftTypeId)) ||
      stagedRequirements.has(cellKey(date, shiftTypeId)) ||
      stagedPublications.has(cellKey(date, shiftTypeId)),
  );
}

/**
 * 月次公開ダイアログの「公開する最終日」の初期値を決める。
 * 公開できる範囲の最終日（提案）を優先し、なければ最後の公開済み日、それもなければ未選択（null）。
 */
export function resolveInitialThrough(
  suggestedThrough: string | null,
  days: readonly string[],
  shiftTypeId: string,
  shiftByCell: ReadonlyMap<string, ShiftViewItem>,
): string | null {
  if (suggestedThrough !== null) return suggestedThrough;
  return (
    days
      .filter((date) => shiftByCell.get(cellKey(date, shiftTypeId))?.status === 'PUBLISHED')
      .at(-1) ?? null
  );
}
