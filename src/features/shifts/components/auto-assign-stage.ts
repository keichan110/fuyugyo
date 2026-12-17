import type {
  AutoAssignContext,
  AutoAssignProposal,
  AutoAssignSlot,
  ShiftViewItem,
} from '../schema';
import type { SavedRequirements, StagedRequirements } from './requirement-stage';
import type { StagedCell } from './shift-manager-types';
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
 * 対象セルの既存内容は白紙から置換し、対象外セルの編集は保持する。
 */
export function applyAutoAssignProposals({
  stagedCells,
  proposals,
}: {
  stagedCells: Map<string, StagedCell>;
  proposals: AutoAssignProposal[];
}): Map<string, StagedCell> {
  const next = new Map(stagedCells);
  for (const proposal of proposals) {
    next.set(cellKey(proposal.date, proposal.shiftTypeId), {
      instructorIds: proposal.instructorIds,
      description: (proposal.reviewReasons ?? []).map((reason) => `要確認: ${reason}`).join('\n'),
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
 * 稼働日の判定に使う枠を現在案へ置き換える。表示月は画面の月データに未保存の配置と必要人数を
 * 枠ごとに重ね、他の月はコンテキストの値を使う。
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
  },
): AutoAssignContext {
  const { month, savedShifts, savedRequirements, stagedCells, stagedRequirements } = plan;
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

  return {
    ...context,
    requiredSlots: [
      ...context.requiredSlots.filter(otherMonths),
      ...[...required].filter(([, count]) => count > 0).map(([key]) => toSlot(key)),
    ],
    staffedSlots: [...context.staffedSlots.filter(otherMonths), ...[...staffed].map(toSlot)],
  };
}
