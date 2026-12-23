import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useBlocker } from '@tanstack/react-router';

import { useAvailabilities } from '@/features/availabilities/queries';
import type { DepartmentCode } from '@/features/departments/schema';
import { clampScheduleMonth, scheduleToday } from '@/lib/schedule-date-range';

import { summarizeProposalMetrics } from '../auto-assign-solver';
import type { AutoAssignSolver } from '../auto-assign-solver-port';
import { createWorkerSolver } from '../auto-assign-worker-solver';
import type { AutoAssignMetrics } from '../auto-assign/criteria';
import { listOperatingDays } from '../operating-streaks';
import { evaluateFrameComposition } from '../qualification-composition';
import {
  useAutoAssignContext,
  useShiftAssignmentCalendar,
  useShiftCreationContext,
  useShiftStaffingRequirements,
  useUpsertAssignments,
} from '../queries';
import type { ShiftViewItem } from '../schema';
import {
  isSameShiftManagerWorkspace,
  otherMonthShiftDay,
  SHIFT_DAY_VIEWPORT_QUERY,
} from '../shift-day-view';
import { summarizeStaffing } from '../staffing';
import { toMonth } from '../view-utils';
import { countCurrentMonthWorkDays, type DetailedCellAssignment } from '../workload';
import { assignmentConflictLabels } from './assignment-conflicts';
import {
  applyAutoAssignProposals,
  contextWithCurrentSlots,
  contextWithStagedAssignments,
  excludePublishedProposals,
} from './auto-assign-stage';
import { resolveAssignmentsByDay } from './calendar-events';
import { preserveStagedVersions, stageAssignment } from './edit-version';
import {
  buildPublicationInputs,
  effectiveStatusByCell,
  stagePublication,
} from './publication-stage';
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
  StagedPublications,
} from './shift-manager-types';
import {
  bulkEditableDays,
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

/**
 * ShiftManager の編集状態、データ取得、副作用、操作ハンドラーをまとめて提供する。
 * `dayDate` はスマホの日の画面で開いている日。指定があれば初期の表示月と選択日をその日に揃える。
 */
export function useShiftManagerController(departmentCode: DepartmentCode, dayDate?: string) {
  const today = scheduleToday();
  const [month, setMonth] = useState(() => toMonth(dayDate ?? today));
  const [selectedCell, setSelectedCell] = useState<SelectedCell | null>(null);
  const [assignmentPanelOpened, setAssignmentPanelOpened] = useState(false);
  const [stagedCells, setStagedCells] = useState<Map<string, StagedCell>>(new Map());
  const [stagedPublications, setStagedPublications] = useState<StagedPublications>(new Map());
  const [pendingNav, setPendingNav] = useState<PendingNavigation | null>(null);
  const [workflowExpanded, setWorkflowExpanded] = useState(false);
  const [autoAssignMetrics, setAutoAssignMetrics] = useState<AutoAssignMetrics | null>(null);
  const [autoAssignMode, setAutoAssignMode] = useState(false);
  const [autoAssignDates, setAutoAssignDates] = useState<Set<string>>(new Set());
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
  const isDirty =
    stagedCells.size > 0 || stagedRequirements.size > 0 || stagedPublications.size > 0;
  // 同じセルの割り当て・必要人数・公開状態が複数未保存でも1件として数える
  const dirtyCount = useMemo(
    () =>
      new Set([...stagedCells.keys(), ...stagedRequirements.keys(), ...stagedPublications.keys()])
        .size,
    [stagedCells, stagedRequirements, stagedPublications],
  );
  const blocker = useBlocker({
    // 同じ部門のシフト管理内の移動（一覧と日の画面の往復・日の切り替え）では未保存の変更を保持する。
    // ただしスマホで別の月の日へ移る（ブラウザの戻る・進む）と月ごと切り替わるため、
    // URL が変わる前に止めて確認する。PC は URL の日付を使わないので対象外。
    shouldBlockFn: ({ current, next }) =>
      isDirty &&
      (!isSameShiftManagerWorkspace(current, next) ||
        (window.matchMedia(SHIFT_DAY_VIEWPORT_QUERY).matches &&
          otherMonthShiftDay(current, next, month) !== undefined)),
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

  // 月をまたぐ日の移動で、URL の更新が反映されるまでの対象日。反映前の URL との食い違いを無視するために持つ。
  const pendingDayRef = useRef<string | null>(null);
  const requestedDayRef = useRef<string | null>(null);

  const applyNavigation = useCallback(
    (nav: PendingNavigation) => {
      const selectedDate = nav.type === 'month' ? nav.selectedDate : undefined;
      if (nav.type === 'month') {
        setMonth(nav.nextMonth);
        if (selectedDate) {
          pendingDayRef.current = selectedDate;
          setSelectedCell((current) => ({
            date: selectedDate,
            shiftTypeId: current?.shiftTypeId ?? '',
          }));
        }
        nav.onApplied?.();
      } else {
        setSelectedCell((current) => ({
          date: current?.date ?? days[0] ?? scheduleToday(),
          shiftTypeId: nav.nextShiftTypeId,
        }));
      }
      setStagedCells(new Map());
      setStagedRequirements(new Map());
      setStagedPublications(new Map());
      setShortageByCell(new Map());
      setAutoAssignMetrics(null);
      setAssignmentPanelOpened(selectedDate !== undefined);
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

  // URL の日（スマホの日の画面）を選択状態へ反映する。同じ月なら選択日を揃え、別の月なら
  // 既存の確認経路で月ごと切り替える（ブラウザの戻る・進むで別の月の日へ移ったとき）。
  useEffect(() => {
    if (!dayDate) return;
    if (pendingDayRef.current === dayDate) pendingDayRef.current = null;
    if (toMonth(dayDate) === month) {
      setSelectedCell((current) =>
        current?.date === dayDate
          ? current
          : { date: dayDate, shiftTypeId: current?.shiftTypeId ?? '' },
      );
      setAssignmentPanelOpened(true);
      return;
    }
    // 自分で月を切り替えた直後や、確認で取り消した日は繰り返し要求しない
    if (pendingDayRef.current !== null || requestedDayRef.current === dayDate) return;
    requestedDayRef.current = dayDate;
    requestNavigation({ type: 'month', nextMonth: toMonth(dayDate), selectedDate: dayDate });
  }, [dayDate, month, requestNavigation]);

  // 履歴の移動を止めていて、移動先が別の月の日ならその日
  const blockedMonthDay =
    blocker.status === 'blocked'
      ? otherMonthShiftDay(blocker.current, blocker.next, month)
      : undefined;
  const confirmNavigation = () => {
    if (blocker.status === 'blocked') {
      // 同じ画面に留まる移動は作り直されないため、先に月の切り替えと破棄を適用する
      if (blockedMonthDay) {
        applyNavigation({
          type: 'month',
          nextMonth: toMonth(blockedMonthDay),
          selectedDate: blockedMonthDay,
        });
      }
      blocker.proceed?.();
    } else if (pendingNav) applyNavigation(pendingNav);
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
  // 編集ロックと表示は、手元の公開トグルを重ねた状態で判定する
  const statusByCell = useMemo(
    () => effectiveStatusByCell(shiftByCell, stagedPublications),
    [shiftByCell, stagedPublications],
  );
  // 稼働日の判定に使う枠を、画面で見えている現在案へそろえたコンテキスト。
  // 自動割当と要確認一覧が同じ稼働日の列を使うよう、ここで一度だけ組み立てる。
  const currentContext = useMemo(() => {
    if (!autoAssignContext.data || !monthly.data || !requirementsReady) return undefined;
    return contextWithCurrentSlots(autoAssignContext.data, {
      month,
      savedShifts: [...shiftByCell.values()].map((shift) => ({
        date: shift.date,
        shiftTypeId: shift.shiftType.id,
        assignedCount: shift.assignedInstructors.length,
      })),
      savedRequirements,
      stagedCells,
      stagedRequirements,
      stagedPublications,
    });
  }, [
    autoAssignContext.data,
    monthly.data,
    requirementsReady,
    month,
    shiftByCell,
    savedRequirements,
    stagedCells,
    stagedRequirements,
    stagedPublications,
  ]);
  const operatingDays = useMemo(
    () => (currentContext ? listOperatingDays(currentContext) : undefined),
    [currentContext],
  );
  // 手動編集で内容が変わった枠には、以前の提案結果を表示しない。
  // 指標は生成時点の値なので、提案の対象枠を編集したときだけ3つまとめて取り下げる。
  const clearCellProposal = useCallback(
    (key: string) => {
      if (!shortageByCell.has(key)) return;
      setAutoAssignMetrics(null);
      setShortageByCell((current) => {
        const next = new Map(current);
        next.delete(key);
        return next;
      });
    },
    [shortageByCell],
  );
  const stageCell = useCallback(
    (cellKeyValue: string, next: StagedCell) => {
      // 公開中の枠は配置を変えられない（備考だけ編集できる）。比較対象は手元の配置
      if (isPublishedCell(statusByCell, cellKeyValue)) {
        const currentIds = new Set(
          stagedCells.get(cellKeyValue)?.instructorIds ??
            shiftByCell.get(cellKeyValue)?.assignedInstructors.map(({ id }) => id),
        );
        const nextIds = new Set(next.instructorIds);
        if (nextIds.size !== currentIds.size || [...nextIds].some((id) => !currentIds.has(id))) {
          return;
        }
      }
      setStagedCells((prev) => stageAssignment(prev, cellKeyValue, next, shiftByCell));
      clearCellProposal(cellKeyValue);
    },
    [clearCellProposal, shiftByCell, statusByCell, stagedCells],
  );
  const resetStage = () => {
    setStagedCells(new Map());
    setStagedRequirements(new Map());
    setStagedPublications(new Map());
    setShortageByCell(new Map());
    setAutoAssignMetrics(null);
  };
  const stageRequirement = useCallback(
    (date: string, shiftTypeId: string, requiredCount: number | null) => {
      const key = cellKey(date, shiftTypeId);
      if (isPublishedCell(statusByCell, key)) return;
      clearCellProposal(key);
      setStagedRequirements((prev) => {
        const next = applyStagedRequirement(prev, savedRequirements, key, requiredCount);
        return preserveStagedVersions(next, prev, shiftByCell);
      });
    },
    [clearCellProposal, savedRequirements, shiftByCell, statusByCell],
  );
  /** 公開トグルを切り替える。通信はせず、保存するまで手元に保持する。 */
  const togglePublication = useCallback(
    (date: string, shiftTypeId: string) => {
      const key = cellKey(date, shiftTypeId);
      const status = isPublishedCell(statusByCell, key) ? 'DRAFT' : 'PUBLISHED';
      setStagedPublications((previous) =>
        stagePublication({
          previous,
          key,
          status,
          saved: shiftByCell.get(key),
          draft: stagedCells.get(key) ?? stagedRequirements.get(key),
        }),
      );
    },
    [shiftByCell, statusByCell, stagedCells, stagedRequirements],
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
      !isPublishedCell(statusByCell, cellKey(date, activeShiftTypeId)) &&
      isAutoAssignSelectable(stagedRequirements, savedRequirements, date, activeShiftTypeId),
    [stagedRequirements, savedRequirements, activeShiftTypeId, statusByCell],
  );

  // 必要人数の取得後に、選べる日が1日もないか（取得前は判定しない）
  const hasNoAutoAssignSelectableDates =
    requirementsReady && !days.some(isAutoAssignSelectableDate);

  // 一括設定の対象にできる（公開済みでない）日。件数表示と適用で共用する
  const editableDates = useMemo(
    () => bulkEditableDays(editableDays(days, activeShiftTypeId, statusByCell), today),
    [days, activeShiftTypeId, statusByCell, today],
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

  // 選択中の日に配置・備考がある場合は、割当案が配置を置き換えることを実行前に案内する。
  const autoAssignReplacedDateCount = [...autoAssignDates].filter((date) => {
    const key = cellKey(date, activeShiftTypeId);
    const staged = stagedCells.get(key);
    const saved = shiftByCell.get(key);
    const assignmentCount = staged?.instructorIds.length ?? saved?.assignedInstructors.length ?? 0;
    const description = staged ? staged.description : saved?.description;
    return assignmentCount > 0 || !!description?.trim();
  }).length;

  const startAutoAssign = () => {
    // 手動の配置を残し、未保存の編集を含めて担当者がいない日だけを初期選択する。
    setAutoAssignDates(
      new Set(
        bulkEditableDays(days, today).filter(
          (date) => isAutoAssignSelectableDate(date) && !assignmentsByDay.get(date)?.length,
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
  const canRunAutoAssign = !!currentContext && !activeShiftTypeMissingCertification;

  const runAutoAssign = async () => {
    // canRunAutoAssign では型が絞り込めないため、コンテキストと種別 ID を改めて確認する
    if (!canRunAutoAssign || !currentContext || !activeShiftTypeId) return;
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
      const context = contextWithStagedAssignments(currentContext, stagedCells);
      const params = { shiftTypeId: activeShiftTypeId, ...targets };
      const { proposals } = await autoAssignSolver({ context, params, variant });
      const safeProposals = excludePublishedProposals(proposals, statusByCell);
      setStagedCells((current) => {
        const next = applyAutoAssignProposals({
          stagedCells: current,
          proposals: safeProposals,
          shiftByCell,
        });
        return preserveStagedVersions(next, current, shiftByCell);
      });
      setShortageByCell(
        new Map(
          safeProposals.map((proposal) => [
            cellKey(proposal.date, proposal.shiftTypeId),
            proposal.shortage,
          ]),
        ),
      );
      setAutoAssignMetrics(summarizeProposalMetrics(context, params, safeProposals));
      if (safeProposals.length > 0) setWorkflowExpanded(false);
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
    const publications = buildPublicationInputs({
      stagedPublications,
      stagedCells,
      stagedRequirements,
      shiftByCell,
    });
    upsertMonthly.mutate(
      { month, departmentCode, cells, requirements: stagedRequirementInputs, publications },
      {
        onSuccess: () => {
          setStagedCells(new Map());
          setStagedRequirements(new Map());
          setStagedPublications(new Map());
          setShortageByCell(new Map());
          setAutoAssignMetrics(null);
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
    operatingDays,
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
    autoAssignMode,
    availabilities,
    blocker,
    blockedMonthDay,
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
    autoAssignMetrics,
    setAutoAssignDates,
    setAutoAssignMode,
    setAssignmentPanelOpened,
    setWeekdayRequiredCount,
    setWeekendHolidayRequiredCount,
    setWorkflowExpanded,
    shortageByCell,
    stageCell,
    // 公開状態か公開中の内容が変わる保存（保存ボタンの文言を切り替える）
    hasStagedPublicationChanges:
      stagedPublications.size > 0 ||
      [...stagedCells.keys(), ...stagedRequirements.keys()].some((key) =>
        isPublishedCell(shiftByCell, key),
      ),
    // 公開状態や公開中の配置・必要人数は変えず、公開中の備考だけを変える保存か
    hasOnlyStagedPublishedNotes:
      stagedPublications.size === 0 &&
      stagedRequirements.size === 0 &&
      stagedCells.size > 0 &&
      buildPublicationInputs({
        stagedPublications,
        stagedCells,
        stagedRequirements,
        shiftByCell,
      }).length === 0 &&
      [...stagedCells.keys()].some((key) => isPublishedCell(shiftByCell, key)),
    stagedCells,
    stagedPublications,
    statusByCell,
    togglePublication,
    startAutoAssign,
    upsertMonthly,
    weekdayRequiredCount,
    weekendHolidayRequiredCount,
    workflowExpanded,
  };
}
