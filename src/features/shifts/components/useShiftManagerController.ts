import { useCallback, useEffect, useMemo, useState } from 'react';

import { useBlocker } from '@tanstack/react-router';

import { useAvailabilities } from '@/features/availabilities/queries';
import type { DepartmentCode } from '@/features/departments/schema';
import { clampScheduleMonth, scheduleToday } from '@/lib/schedule-date-range';

import type { AutoAssignSolver } from '../auto-assign-solver-port';
import { createWorkerSolver } from '../auto-assign-worker-solver';
import { evaluateFrameComposition } from '../qualification-composition';
import {
  useAutoAssignContext,
  useShiftAssignmentCalendar,
  useShiftCreationContext,
  useShiftStaffingRequirements,
  useUpsertAssignments,
} from '../queries';
import type { ShiftViewItem } from '../schema';
import { summarizeStaffing } from '../staffing';
import { toMonth } from '../view-utils';
import { countCurrentMonthWorkDays, type DetailedCellAssignment } from '../workload';
import { assignmentConflictLabels } from './assignment-conflicts';
import { cellHasPlacementOrNote, planAutoAssignRange } from './auto-assign-range';
import {
  applyAutoAssignProposals,
  contextWithStagedAssignments,
  excludePublishedProposals,
} from './auto-assign-stage';
import { resolveAssignmentsByDay } from './calendar-events';
import { preserveStagedVersions, stageAssignment } from './edit-version';
import {
  applyBulkRequirements,
  stageRequirement as applyStagedRequirement,
  bulkRequirementTargetDates,
  effectiveRequiredCount,
  isAutoAssignSelectable,
  planAutoAssignTargets,
  type StagedRequirements,
} from './requirement-stage';
import { reconcileShiftManagerSelection } from './shift-manager-selection';
import type {
  PendingNavigation,
  SelectedCell,
  ShortageByCell,
  StagedCell,
} from './shift-manager-types';
import {
  cellKey,
  editableDays,
  isPublishedCell,
  monthDays,
  monthLastDate,
  splitCellKey,
} from './shift-manager-utils';

/**
 * 自動割当の生成器。呼び出し口はポート（{@link AutoAssignSolver}）越しに固定してあるため、
 * 将来 AI 割当へ移行する際はこの1行を別実装（例: サーバー AI ソルバー）へ差し替えるだけで済む。
 */
const autoAssignSolver: AutoAssignSolver = createWorkerSolver();

/** ShiftManager の編集状態、データ取得、副作用、操作ハンドラーをまとめて提供する。 */
export function useShiftManagerController(departmentCode: DepartmentCode) {
  const [month, setMonth] = useState(() => toMonth(scheduleToday()));
  const [selectedCell, setSelectedCell] = useState<SelectedCell | null>(null);
  const [assignmentPanelOpened, setAssignmentPanelOpened] = useState(false);
  const [stagedCells, setStagedCells] = useState<Map<string, StagedCell>>(new Map());
  const [pendingNav, setPendingNav] = useState<PendingNavigation | null>(null);
  const [autoAssignMode, setAutoAssignMode] = useState(false);
  const [autoAssignDates, setAutoAssignDates] = useState<Set<string>>(new Set());
  // 期間選択で見つかった必要人数未設定の日数。期間を適用していないときは null。
  const [autoAssignUnsetCount, setAutoAssignUnsetCount] = useState<number | null>(null);
  // 一括設定の平日／土日祝の人数。空欄は 0 に丸めず '' で保持する。
  const [weekdayRequiredCount, setWeekdayRequiredCount] = useState<number | ''>(2);
  const [weekendHolidayRequiredCount, setWeekendHolidayRequiredCount] = useState<number | ''>(3);
  const [stagedRequirements, setStagedRequirements] = useState<StagedRequirements>(new Map());
  const [bulkModalOpened, setBulkModalOpened] = useState(false);
  const [isAutoAssigning, setIsAutoAssigning] = useState(false);
  // 「別の案を出す」で異なる提案を得るための連番。実行のたびに増やす。
  const [autoAssignVariant, setAutoAssignVariant] = useState(0);
  const [shortageByCell, setShortageByCell] = useState<ShortageByCell>(new Map());
  // ステージ済みセルの Instructor 名を解決するためのローカルレジストリ。
  // 月次ビューと編集パネルの候補で見た Instructor を蓄積する。
  const [nameById, setNameById] = useState<Map<string, string>>(new Map());

  const formData = useShiftCreationContext(departmentCode);
  const monthly = useShiftAssignmentCalendar(month);
  const autoAssignContext = useAutoAssignContext(departmentCode, month);
  const availabilities = useAvailabilities(`${month}-01`, monthLastDate(month));
  const requirements = useShiftStaffingRequirements(month);
  const upsertMonthly = useUpsertAssignments();
  const days = useMemo(() => monthDays(month), [month]);
  // 必要人数は取得できるまで未設定と区別できないため、取得完了を ready として扱う
  const requirementsReady = requirements.data !== undefined;
  const savedRequirements = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of requirements.data ?? []) {
      if (row.departmentCode === departmentCode) {
        map.set(cellKey(row.date, row.shiftTypeId), row.requiredCount);
      }
    }
    return map;
  }, [requirements.data, departmentCode]);
  const isDirty = stagedCells.size > 0 || stagedRequirements.size > 0;
  // 同じセルの割り当てと必要人数の両方が未保存でも1件として数える
  const dirtyCount = useMemo(
    () => new Set([...stagedCells.keys(), ...stagedRequirements.keys()]).size,
    [stagedCells, stagedRequirements],
  );
  const blocker = useBlocker({
    shouldBlockFn: () => isDirty,
    enableBeforeUnload: () => isDirty,
    withResolver: true,
  });

  const activeShiftTypeId = selectedCell?.shiftTypeId ?? formData.data?.shiftTypes[0]?.id ?? '';
  // 取得前や該当なしは undefined。表示先ごとに既存の代替表示（空文字など）へ置き換える
  const activeShiftTypeName = formData.data?.shiftTypes.find(
    (type) => type.id === activeShiftTypeId,
  )?.name;
  const registerInstructorNames = useCallback((entries: Array<{ id: string; name: string }>) => {
    setNameById((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const entry of entries) {
        if (next.get(entry.id) !== entry.name) {
          next.set(entry.id, entry.name);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  useEffect(() => {
    if (!monthly.data) return;
    const entries = monthly.data.shifts.flatMap((shift) =>
      shift.assignedInstructors.map((inst) => ({ id: inst.id, name: inst.displayName })),
    );
    if (entries.length > 0) registerInstructorNames(entries);
  }, [monthly.data, registerInstructorNames]);

  // 自動割当の提案は保存済み勤務を持たない人も含むため、候補の表示名を先に登録しておく
  useEffect(() => {
    if (!autoAssignContext.data) return;
    registerInstructorNames(
      autoAssignContext.data.instructors.map((instructor) => ({
        id: instructor.id,
        name: instructor.displayName,
      })),
    );
  }, [autoAssignContext.data, registerInstructorNames]);

  useEffect(() => {
    setSelectedCell((current) => {
      const next = reconcileShiftManagerSelection({
        selection: current,
        days,
        shiftTypeIds: formData.data?.shiftTypes.map((shiftType) => shiftType.id) ?? [],
      });
      return current?.date === next?.date && current?.shiftTypeId === next?.shiftTypeId
        ? current
        : next;
    });
  }, [days, formData.data]);

  const applyNavigation = useCallback(
    (nav: PendingNavigation) => {
      if (nav.type === 'month') setMonth(nav.nextMonth);
      else {
        setSelectedCell((current) => ({
          date: current?.date ?? days[0] ?? scheduleToday(),
          shiftTypeId: nav.nextShiftTypeId,
        }));
      }
      setStagedCells(new Map());
      setStagedRequirements(new Map());
      setAssignmentPanelOpened(false);
      // 日付選択は表示中の部門・種別・月が前提なので、切り替えたら終了する
      setAutoAssignMode(false);
    },
    [days],
  );

  /** 画面内の表示切り替えを要求する。dirty ならモーダルで確認、そうでなければ即時適用する。 */
  const requestNavigation = useCallback(
    (nav: PendingNavigation) => {
      if (isAutoAssigning) return;
      if (nav.type === 'month') {
        nav = { ...nav, nextMonth: clampScheduleMonth(nav.nextMonth, scheduleToday()) };
        if (nav.nextMonth === month) return;
      }
      if (!isDirty) {
        applyNavigation(nav);
        return;
      }
      setPendingNav(nav);
    },
    [applyNavigation, isDirty, isAutoAssigning, month],
  );

  const confirmNavigation = () => {
    if (blocker.status === 'blocked') blocker.proceed?.();
    else if (pendingNav) applyNavigation(pendingNav);
    setPendingNav(null);
  };
  const cancelNavigation = () => {
    setPendingNav(null);
    blocker.reset?.();
  };
  const shiftByCell = useMemo(() => {
    const map = new Map<string, ShiftViewItem>();
    for (const shift of monthly.data?.shifts ?? []) {
      if (shift.department.code === departmentCode) {
        map.set(cellKey(shift.date, shift.shiftType.id), shift);
      }
    }
    return map;
  }, [monthly.data, departmentCode]);
  const stageCell = useCallback(
    (cellKeyValue: string, next: StagedCell) => {
      if (isPublishedCell(shiftByCell, cellKeyValue)) return;
      setStagedCells((prev) => stageAssignment(prev, cellKeyValue, next, shiftByCell));
    },
    [shiftByCell],
  );
  const resetStage = () => {
    setStagedCells(new Map());
    setStagedRequirements(new Map());
  };
  const stageRequirement = useCallback(
    (date: string, shiftTypeId: string, requiredCount: number | null) => {
      if (isPublishedCell(shiftByCell, cellKey(date, shiftTypeId))) return;
      setStagedRequirements((prev) => {
        const key = cellKey(date, shiftTypeId);
        const next = applyStagedRequirement(prev, savedRequirements, key, requiredCount);
        return preserveStagedVersions(next, prev, shiftByCell);
      });
    },
    [savedRequirements, shiftByCell],
  );

  // 表示中のシフト種別について、日ごとの表示用の必要人数（取得前は null 自体を返さない）
  const requiredByDay = useMemo(() => {
    if (!requirementsReady) return null;
    return new Map(
      days.map((date) => [
        date,
        effectiveRequiredCount(
          stagedRequirements,
          savedRequirements,
          cellKey(date, activeShiftTypeId),
        ),
      ]),
    );
  }, [requirementsReady, days, stagedRequirements, savedRequirements, activeShiftTypeId]);

  // 自動割当で選べるのは、実効値が1名以上の日だけ（未設定と0名は対象外）
  const isAutoAssignSelectableDate = useCallback(
    (date: string) =>
      !isPublishedCell(shiftByCell, cellKey(date, activeShiftTypeId)) &&
      isAutoAssignSelectable(stagedRequirements, savedRequirements, date, activeShiftTypeId),
    [stagedRequirements, savedRequirements, activeShiftTypeId, shiftByCell],
  );

  // 必要人数の取得後に、選べる日が1日もないか（取得前は判定しない）
  const hasNoAutoAssignSelectableDates =
    requirementsReady && !days.some(isAutoAssignSelectableDate);

  // 一括設定の対象にできる（公開済みでない）日。件数表示と適用で共用する
  const editableDates = useMemo(
    () => editableDays(days, activeShiftTypeId, shiftByCell),
    [days, activeShiftTypeId, shiftByCell],
  );
  const bulkTargetDates = useMemo(
    () =>
      bulkRequirementTargetDates({
        dates: editableDates,
        shiftTypeId: activeShiftTypeId,
        staged: stagedRequirements,
        saved: savedRequirements,
      }),
    [editableDates, activeShiftTypeId, stagedRequirements, savedRequirements],
  );
  const applyBulkRequirementCounts = () => {
    if (weekdayRequiredCount === '' || weekendHolidayRequiredCount === '') return;
    setStagedRequirements((prev) => {
      const next = applyBulkRequirements({
        dates: editableDates,
        shiftTypeId: activeShiftTypeId,
        staged: prev,
        saved: savedRequirements,
        counts: { weekday: weekdayRequiredCount, weekendHoliday: weekendHolidayRequiredCount },
      });
      return preserveStagedVersions(next, prev, shiftByCell);
    });
    setBulkModalOpened(false);
  };

  // 未保存の編集を含めた画面上の配置・備考があるか。期間選択の除外と置換の案内で共用する
  const hasPlacementOrNote = useCallback(
    (date: string) => {
      const key = cellKey(date, activeShiftTypeId);
      return cellHasPlacementOrNote(stagedCells.get(key), shiftByCell.get(key));
    },
    [stagedCells, shiftByCell, activeShiftTypeId],
  );

  // 選択中の日のうち、割当案で既存の配置・備考が置き換わる日数
  const autoAssignReplacedDateCount = useMemo(
    () => [...autoAssignDates].filter(hasPlacementOrNote).length,
    [autoAssignDates, hasPlacementOrNote],
  );

  /** 開始日・終了日（両端を含む）の対象日で現在の選択を置き換える。適用できない入力なら何もしない。 */
  const selectAutoAssignRange = (start: string, end: string) => {
    const plan = planAutoAssignRange({
      start,
      end,
      days,
      isSelectable: isAutoAssignSelectableDate,
      isUnset: (date) =>
        !isPublishedCell(shiftByCell, cellKey(date, activeShiftTypeId)) &&
        effectiveRequiredCount(
          stagedRequirements,
          savedRequirements,
          cellKey(date, activeShiftTypeId),
        ) === null,
      hasContent: hasPlacementOrNote,
    });
    if (plan.problem) return;
    setAutoAssignDates(new Set(plan.dates));
    setAutoAssignUnsetCount(plan.unsetCount);
  };

  /** 自動割当の対象日の選択をすべて解除する。 */
  const clearAutoAssignDates = () => {
    setAutoAssignDates(new Set());
    setAutoAssignUnsetCount(null);
  };

  const startAutoAssign = () => {
    setAutoAssignUnsetCount(null);
    setAutoAssignDates(
      new Set(
        days.filter(
          (date) =>
            isAutoAssignSelectableDate(date) &&
            (shiftByCell.get(cellKey(date, activeShiftTypeId))?.assignedInstructors.length ?? 0) ===
              0,
        ),
      ),
    );
    setAutoAssignMode(true);
  };

  // 開いているシフト種別に必要資格がなければ提案できない（取得前は判定しない）
  const activeShiftTypeMissingCertification = autoAssignContext.data
    ? (autoAssignContext.data.frames.find((frame) => frame.shiftTypeId === activeShiftTypeId)
        ?.certificationTiers.length ?? 0) === 0
    : false;

  // 自動割当に必要なデータが揃い、開いている種別に必要資格がある
  const canRunAutoAssign =
    !!autoAssignContext.data && requirementsReady && !activeShiftTypeMissingCertification;

  const runAutoAssign = async () => {
    // canRunAutoAssign では型が絞り込めないため、コンテキストと種別 ID を改めて確認する
    if (!canRunAutoAssign || !autoAssignContext.data || !activeShiftTypeId) return;
    // 選択済みの日のうち、実効値が1名以上の日だけを対象にする
    const targets = planAutoAssignTargets({
      dates: [...autoAssignDates].filter(isAutoAssignSelectableDate),
      shiftTypeId: activeShiftTypeId,
      staged: stagedRequirements,
      saved: savedRequirements,
    });
    // 対象が空なら既存の割り当てに触れず、ソルバーも呼ばない
    if (targets.targetDates.length === 0) return;
    setIsAutoAssigning(true);
    const variant = autoAssignVariant;
    setAutoAssignVariant((current) => current + 1);
    try {
      const { proposals } = await autoAssignSolver({
        context: contextWithStagedAssignments(autoAssignContext.data, stagedCells),
        params: { shiftTypeId: activeShiftTypeId, ...targets },
        variant,
      });
      setStagedCells((current) => {
        const safeProposals = excludePublishedProposals(proposals, shiftByCell);
        const next = applyAutoAssignProposals({ stagedCells: current, proposals: safeProposals });
        return preserveStagedVersions(next, current, shiftByCell);
      });
      setShortageByCell(
        new Map(
          proposals.map((proposal) => [
            cellKey(proposal.date, proposal.shiftTypeId),
            proposal.shortage,
          ]),
        ),
      );
      setAutoAssignMode(false);
    } catch {
      // 失敗時はステージを変更せず、日付選択モードを維持して再試行を許す。
    } finally {
      setIsAutoAssigning(false);
    }
  };

  const changeActiveShiftType = useCallback(
    (shiftTypeId: string) => {
      if (shiftTypeId !== activeShiftTypeId) {
        requestNavigation({ type: 'shiftType', nextShiftTypeId: shiftTypeId });
      }
    },
    [activeShiftTypeId, requestNavigation],
  );
  const openAssignmentPanel = useCallback((cell: SelectedCell) => {
    setSelectedCell(cell);
    setAssignmentPanelOpened(true);
  }, []);

  const conflictLabelById = useMemo(() => {
    if (!selectedCell || !formData.data) return new Map<string, string>();
    return assignmentConflictLabels({
      selectedCell,
      departmentCode,
      shiftTypes: formData.data.shiftTypes,
      stagedCells,
      savedShifts: monthly.data?.shifts ?? [],
    });
  }, [selectedCell, departmentCode, formData.data, stagedCells, monthly.data]);

  /** 人別の負荷表示用に、当月の保存済み（全部門）とステージ済み（現部門）を部門・種別名つきで渡す */
  const detailedAssignments = useMemo(() => {
    const typeNameById = new Map(
      (formData.data?.shiftTypes ?? []).map((type) => [type.id, type.name]),
    );
    const saved: DetailedCellAssignment[] = (monthly.data?.shifts ?? []).map((shift) => ({
      date: shift.date,
      departmentCode: shift.department.code,
      departmentName: shift.department.name,
      shiftTypeId: shift.shiftType.id,
      shiftTypeName: shift.shiftType.name,
      instructorIds: shift.assignedInstructors.map((instructor) => instructor.id),
    }));
    const staged: DetailedCellAssignment[] = Array.from(stagedCells.entries()).map(
      ([key, cell]) => {
        const [date, shiftTypeId] = splitCellKey(key);
        return {
          date,
          departmentCode,
          shiftTypeId,
          shiftTypeName: typeNameById.get(shiftTypeId) ?? '',
          instructorIds: cell.instructorIds,
        };
      },
    );
    return { saved, staged };
  }, [monthly.data, stagedCells, departmentCode, formData.data]);

  const currentMonthWorkDays = useMemo(
    () => countCurrentMonthWorkDays(detailedAssignments.saved, detailedAssignments.staged),
    [detailedAssignments],
  );

  const saveMonthly = () => {
    if (!isDirty) return;
    const cells = Array.from(stagedCells.entries()).map(([key, value]) => {
      const [date, shiftTypeId] = splitCellKey(key);
      return {
        date,
        shiftTypeId,
        description: value.description.trim() || null,
        instructorIds: value.instructorIds,
        expectedRevision: value.expectedRevision,
        expectedShiftId: value.expectedShiftId,
      };
    });
    const stagedRequirementInputs = Array.from(stagedRequirements.entries()).map(([key, value]) => {
      const [date, shiftTypeId] = splitCellKey(key);
      return {
        date,
        shiftTypeId,
        requiredCount: value.requiredCount,
        expectedRevision: value.expectedRevision,
        expectedShiftId: value.expectedShiftId,
      };
    });
    upsertMonthly.mutate(
      { month, departmentCode, cells, requirements: stagedRequirementInputs },
      {
        onSuccess: () => {
          setStagedCells(new Map());
          setStagedRequirements(new Map());
        },
      },
    );
  };

  const assignmentsByDay = useMemo(
    () =>
      resolveAssignmentsByDay({
        days,
        shiftTypeId: activeShiftTypeId,
        shiftByCell,
        stagedCells,
        nameById,
      }),
    [days, activeShiftTypeId, shiftByCell, stagedCells, nameById],
  );

  const staffingSummary = useMemo(
    () =>
      requiredByDay && monthly.data
        ? summarizeStaffing(
            days.map((date) => ({
              required: requiredByDay.get(date) ?? null,
              assigned: assignmentsByDay.get(date)?.length ?? 0,
            })),
          )
        : null,
    [requiredByDay, monthly.data, days, assignmentsByDay],
  );

  // 未保存の配置を含めた日ごとの資格構成。自動割当コンテキストの取得前は判定しない。
  const compositionByDay = useMemo(() => {
    const context = autoAssignContext.data;
    if (!context) return null;
    const frame = context.frames.find((item) => item.shiftTypeId === activeShiftTypeId);
    const tiers = frame?.certificationTiers ?? [];
    const eligibleInstructorIds = new Set(frame?.eligibleInstructorIds ?? []);
    // 候補に居ない人（非ACTIVE・部門資格なし）は資格なし扱いになり、要件外と判定される
    const certificationsById = new Map(
      context.instructors.map((instructor) => [instructor.id, instructor.certificationIds]),
    );
    return new Map(
      days.map((date) => [
        date,
        evaluateFrameComposition({
          assigned: (assignmentsByDay.get(date) ?? []).map((person) => ({
            ...person,
            certificationIds: certificationsById.get(person.id) ?? [],
          })),
          tiers,
          eligibleInstructorIds,
        }),
      ]),
    );
  }, [autoAssignContext.data, activeShiftTypeId, days, assignmentsByDay]);

  const selectedRequirementKey = selectedCell
    ? cellKey(selectedCell.date, selectedCell.shiftTypeId)
    : '';
  const selectedStagedCell = stagedCells.get(selectedRequirementKey);
  const selectedServerShift = shiftByCell.get(selectedRequirementKey);
  const selectedRequiredCount = selectedRequirementKey
    ? effectiveRequiredCount(stagedRequirements, savedRequirements, selectedRequirementKey)
    : null;

  return {
    assignmentsByDay,
    compositionByDay,
    shiftByCell,
    staffingSummary,
    activeShiftTypeId,
    activeShiftTypeName,
    activeShiftTypeMissingCertification,
    canRunAutoAssign,
    isAutoAssignSelectableDate,
    hasNoAutoAssignSelectableDates,
    applyBulkRequirementCounts,
    bulkModalOpened,
    bulkTargetDates,
    dirtyCount,
    requiredByDay,
    requirements,
    requirementsReady,
    savedRequirements,
    selectedRequiredCount,
    selectedStagedRequirement: selectedRequirementKey
      ? stagedRequirements.get(selectedRequirementKey)
      : undefined,
    setBulkModalOpened,
    stageRequirement,
    stagedRequirements,
    autoAssignContext,
    autoAssignDates,
    autoAssignReplacedDateCount,
    autoAssignUnsetCount,
    clearAutoAssignDates,
    selectAutoAssignRange,
    autoAssignMode,
    availabilities,
    blocker,
    cancelNavigation,
    changeActiveShiftType,
    confirmNavigation,
    conflictLabelById,
    currentMonthWorkDays,
    days,
    departmentCode,
    detailedAssignments,
    assignmentPanelOpened,
    formData,
    isAutoAssigning,
    isDirty,
    month,
    monthly,
    nameById,
    openAssignmentPanel,
    pendingNav,
    registerInstructorNames,
    requestNavigation,
    resetStage,
    runAutoAssign,
    saveMonthly,
    selectedAssignmentCount:
      selectedStagedCell?.instructorIds.length ??
      selectedServerShift?.assignedInstructors.length ??
      0,
    selectedCell,
    selectedStagedCell,
    setAutoAssignDates,
    setAutoAssignMode,
    setAssignmentPanelOpened,
    setWeekdayRequiredCount,
    setWeekendHolidayRequiredCount,
    shortageByCell,
    stageCell,
    stagedCells,
    startAutoAssign,
    upsertMonthly,
    weekdayRequiredCount,
    weekendHolidayRequiredCount,
  };
}
