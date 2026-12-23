import type {
  AutoAssignContext,
  AutoAssignProposal,
  AutoAssignSlot,
  ShiftViewItem,
} from '../schema';
import type { SavedRequirements, StagedRequirements } from './requirement-stage';
import type { StagedCell, StagedPublications } from './shift-manager-types';
import { cellKey, isPublishedCell, splitCellKey } from './shift-manager-utils';

/** 公開済み枠への提案を除き、残りの提案を元の順序のまま返す。 */
export function excludePublishedProposals(
  proposals: readonly AutoAssignProposal[],
  shiftByCell: ReadonlyMap<string, Pick<ShiftViewItem, 'status'>>,
): AutoAssignProposal[] {
  return proposals.filter(
    (proposal) => !isPublishedCell(shiftByCell, cellKey(proposal.date, proposal.shiftTypeId)),
  );
}

/**
 * 自動割当の提案をステージ済みセルへ適用する。
 * 対象セルの配置は提案で置き換え、備考は未保存の編集（空欄を含む）を優先して保存済みの値を引き継ぐ。
 * 対象外セルの編集は保持する。
 */
export function applyAutoAssignProposals({
  stagedCells,
  proposals,
  shiftByCell,
}: {
  stagedCells: Map<string, StagedCell>;
  proposals: AutoAssignProposal[];
  shiftByCell: ReadonlyMap<string, Pick<ShiftViewItem, 'description'>>;
}): Map<string, StagedCell> {
  const next = new Map(stagedCells);
  for (const proposal of proposals) {
    const key = cellKey(proposal.date, proposal.shiftTypeId);
    next.set(key, {
      instructorIds: proposal.instructorIds,
      // 空欄にした未保存の編集も残すため、`??` で未編集の場合だけ保存済みの値を使う。
      description: next.get(key)?.description ?? shiftByCell.get(key)?.description ?? '',
    });
  }
  return next;
}

/** 保存済みコンテキストに当該部門の未保存編集を重ね、自動割当の判断へ反映する。 */
export function contextWithStagedAssignments(
  context: AutoAssignContext,
  stagedCells: Map<string, StagedCell>,
): AutoAssignContext {
  const assignments = context.existingAssignments.filter(
    (assignment) =>
      assignment.departmentCode !== context.departmentCode ||
      !stagedCells.has(cellKey(assignment.date, assignment.shiftTypeId)),
  );
  for (const [key, cell] of stagedCells) {
    const [date, shiftTypeId] = splitCellKey(key);
    assignments.push({
      date,
      shiftTypeId,
      departmentCode: context.departmentCode,
      instructorIds: cell.instructorIds,
    });
  }
  return { ...context, existingAssignments: assignments };
}

/**
 * 稼働日の判定に使う枠と公開中の枠を現在案へ置き換える。表示月は画面の月データに未保存の配置・
 * 必要人数・公開状態を枠ごとに重ね、他の月はコンテキストの値を使う。
 */
export function contextWithCurrentSlots(
  context: AutoAssignContext,
  plan: {
    month: string;
    /** 表示月の当該部門の保存済みの枠と配置人数 */
    savedShifts: ReadonlyArray<AutoAssignSlot & { assignedCount: number }>;
    savedRequirements: SavedRequirements;
    stagedCells: ReadonlyMap<string, StagedCell>;
    stagedRequirements: StagedRequirements;
    stagedPublications: StagedPublications;
  },
): AutoAssignContext {
  const {
    month,
    savedShifts,
    savedRequirements,
    stagedCells,
    stagedRequirements,
    stagedPublications,
  } = plan;
  const otherMonths = (slot: AutoAssignSlot) => !slot.date.startsWith(month);
  const toSlot = (key: string): AutoAssignSlot => {
    const [date, shiftTypeId] = splitCellKey(key);
    return { date, shiftTypeId };
  };

  const required = new Map(savedRequirements);
  for (const [key, staged] of stagedRequirements) {
    required.set(key, staged.requiredCount ?? 0);
  }
  const staffed = new Set(
    savedShifts
      .filter((shift) => shift.assignedCount > 0)
      .map((shift) => cellKey(shift.date, shift.shiftTypeId)),
  );
  for (const [key, cell] of stagedCells) {
    if (cell.instructorIds.length > 0) staffed.add(key);
    else staffed.delete(key);
  }

  // 公開中かどうかも手元のトグルに合わせ、ソルバーが対象外にする日を画面と一致させる
  const publishedSlots = context.publishedSlots.filter(
    (slot) =>
      slot.departmentCode !== context.departmentCode ||
      !stagedPublications.has(cellKey(slot.date, slot.shiftTypeId)),
  );
  for (const [key, { status }] of stagedPublications) {
    if (status === 'PUBLISHED') {
      publishedSlots.push({ ...toSlot(key), departmentCode: context.departmentCode });
    }
  }

  return {
    ...context,
    publishedSlots,
    requiredSlots: [
      ...context.requiredSlots.filter(otherMonths),
      ...[...required].filter(([, count]) => count > 0).map(([key]) => toSlot(key)),
    ],
    staffedSlots: [...context.staffedSlots.filter(otherMonths), ...[...staffed].map(toSlot)],
  };
}
