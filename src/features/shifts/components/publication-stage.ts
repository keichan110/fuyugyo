import type { PublicationInput, ShiftViewItem } from '../schema';
import { captureEditVersion } from './edit-version';
import type { StagedRequirements } from './requirement-stage';
import type { StagedCell, StagedPublication, StagedPublications } from './shift-manager-types';
import { isPublishedCell, splitCellKey } from './shift-manager-utils';

type SavedShift = Pick<ShiftViewItem, 'id' | 'revision' | 'status'>;

/**
 * 公開トグルの切り替えをステージする。保存済みの状態（枠なしは下書き）に戻した場合は未保存から外す。
 * 編集開始時の版は、同じ枠の既存のドラフトがあれば引き継ぐ。
 */
export function stagePublication({
  previous,
  key,
  status,
  saved,
  draft,
}: {
  previous: StagedPublications;
  key: string;
  status: ShiftViewItem['status'];
  saved: SavedShift | undefined;
  /** 同じ枠の配置か必要人数のドラフト。版の引き継ぎに使う */
  draft: Pick<StagedPublication, 'expectedRevision' | 'expectedShiftId'> | undefined;
}): StagedPublications {
  const next = new Map(previous);
  if (status === (saved?.status ?? 'DRAFT')) next.delete(key);
  else next.set(key, { status, ...captureEditVersion(previous.get(key) ?? draft, saved) });
  return next;
}

/**
 * 保存済みの公開状態に手元の切り替えを重ねた、画面で使う公開状態を返す。
 * 編集ロックや自動配置の対象の判定は、保存済みではなくこちらを使う。
 */
export function effectiveStatusByCell(
  saved: ReadonlyMap<string, Pick<ShiftViewItem, 'status'>>,
  staged: StagedPublications,
): ReadonlyMap<string, Pick<ShiftViewItem, 'status'>> {
  const next = new Map<string, Pick<ShiftViewItem, 'status'>>(saved);
  for (const [key, { status }] of staged) next.set(key, { status });
  return next;
}

/**
 * 保存 API に送る公開状態の指定を組み立てる。
 * 公開を維持したまま配置・必要人数を変える枠は、公開を明示しないとサーバーに拒否されるため加える。
 */
export function buildPublicationInputs({
  stagedPublications,
  stagedCells,
  stagedRequirements,
  shiftByCell,
}: {
  stagedPublications: StagedPublications;
  stagedCells: ReadonlyMap<string, StagedCell>;
  stagedRequirements: StagedRequirements;
  shiftByCell: ReadonlyMap<string, ShiftViewItem>;
}): PublicationInput[] {
  const publications = new Map(stagedPublications);
  for (const key of new Set([...stagedCells.keys(), ...stagedRequirements.keys()])) {
    if (publications.has(key) || !isPublishedCell(shiftByCell, key)) continue;
    const saved = shiftByCell.get(key);
    const cell = stagedCells.get(key);
    const requirement = stagedRequirements.get(key);
    const savedIds = new Set(saved?.assignedInstructors.map(({ id }) => id));
    const assignmentChanged =
      cell !== undefined &&
      (new Set(cell.instructorIds).size !== savedIds.size ||
        cell.instructorIds.some((id) => !savedIds.has(id)));
    const requirementChanged =
      requirement !== undefined && requirement.requiredCount !== saved?.requiredCount;
    if (!assignmentChanged && !requirementChanged) continue;
    publications.set(key, {
      status: 'PUBLISHED',
      ...captureEditVersion(cell ?? requirement, saved),
    });
  }
  return Array.from(publications, ([key, publication]) => {
    const [date, shiftTypeId] = splitCellKey(key);
    return { date, shiftTypeId, ...publication };
  });
}
