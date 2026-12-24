import { useEffect, useRef, useState } from 'react';

import { Box, Select, Stack, Text, Title } from '@mantine/core';

import { ErrorAlert } from '@/components/AppAlert';
import { UnsavedChangesBar } from '@/components/UnsavedChangesBar';
import { useMe } from '@/features/auth/queries';
import { getDepartmentAppearance } from '@/features/departments/appearance';
import type { DepartmentCode } from '@/features/departments/schema';
import { WeatherAttribution } from '@/features/weather';

import { isDayInSchedule } from '../shift-day-view';
import { toMonth } from '../view-utils';
import { AssignmentChangesControl } from './AssignmentChangesControl';
import { CalendarDisplayKey } from './CalendarDisplayKey';
import { MobileListUnsavedBar } from './MobileListUnsavedBar';
import { cellKey } from './shift-manager-utils';
import { ShiftAnalysis } from './ShiftAnalysis';
import { ShiftAssignmentForm } from './ShiftAssignmentForm';
import { ShiftMonthNavigator } from './ShiftCalendarHeader';
import type { ShiftDayAnalysisScope } from './ShiftDayAnalysis';
import type { AnalysisPerson } from './ShiftDayPersonAnalysis';
import { ShiftDayView, type ShiftDayTab } from './ShiftDayView';
import classes from './ShiftManager.module.css';
import { ShiftManagerCalendar } from './ShiftManagerCalendar';
import { ShiftManagerDialogs } from './ShiftManagerDialogs';
import { useShiftManagerController } from './useShiftManagerController';

type ShiftManagerProps = {
  departmentCode: DepartmentCode;
  /** スマホ（48em 未満）か。スマホでは日付を押すと日の画面を開く。 */
  isMobile: boolean;
  /** スマホの日の画面で開いている日（URL の日）。PC・一覧表示では undefined。 */
  dayDate?: string | undefined;
  /** 一覧から日の画面を開く（履歴を追加する）。 */
  onOpenDay: (date: string) => void;
  /** 日の画面の中で日を切り替える（履歴を置換する。人別分析の履歴が残っていれば先に取り除く）。 */
  onChangeDay: (date: string) => void;
  /** 日の画面から一覧へ戻る。 */
  onExitDay: () => void;
  /** 候補者から人別分析を開いたときの履歴（URL の目印）が残っているか。 */
  personEntryActive: boolean;
  /** 人別分析の履歴を1件積む。 */
  onPushPersonEntry: () => void;
  /** 積んだ履歴を取り除いて、同じ日の配置へ戻る。 */
  onPopPersonEntry: () => void;
};

/** シフト枠（日付 × 部門 × シフト種別）を月間シフト表で編集する管理コンポーネント。 */
export function ShiftManager({
  departmentCode,
  isMobile,
  dayDate,
  onOpenDay,
  onChangeDay,
  onExitDay,
  personEntryActive,
  onPushPersonEntry,
  onPopPersonEntry,
}: ShiftManagerProps) {
  const controller = useShiftManagerController(departmentCode, dayDate);
  const me = useMe();
  // 月や勤務種別の切り替えで中身が作り直されても、日の画面の状態は保つ
  const [dayTab, setDayTab] = useState<ShiftDayTab>('placement');
  const [analysisScope, setAnalysisScope] = useState<ShiftDayAnalysisScope>('month');
  const [analysisPerson, setAnalysisPerson] = useState<AnalysisPerson | null>(null);
  // 目印を自分で外す操作（取り除く・日の切替で置換）の間は、戻る操作と見なして配置へ戻さない
  const leavingEntryRef = useRef(false);
  const previousEntryActiveRef = useRef(personEntryActive);
  useEffect(() => {
    // ブラウザーの戻る操作で目印が消えたら、同じ日の配置へ戻す
    if (previousEntryActiveRef.current && !personEntryActive && !leavingEntryRef.current) {
      setDayTab('placement');
    }
    if (!personEntryActive) leavingEntryRef.current = false;
    previousEntryActiveRef.current = personEntryActive;
  }, [personEntryActive]);

  /**
   * 配置タブへ戻る。候補者から開いて積んだ履歴が残っていれば取り除き、
   * 同じ日の画面が履歴に重複して残らないようにする。
   */
  const returnToPlacement = () => {
    setDayTab('placement');
    if (personEntryActive) {
      leavingEntryRef.current = true;
      onPopPersonEntry();
    }
  };
  const changeDayTab = (tab: ShiftDayTab) => {
    if (tab === 'placement') returnToPlacement();
    else setDayTab(tab);
  };
  const selectAnalysisPerson = (person: AnalysisPerson) => {
    setAnalysisPerson(person);
    setAnalysisScope('person');
    setDayTab('analysis');
  };

  return (
    <ShiftManagerContent
      key={`${controller.month}:${controller.departmentCode}:${controller.activeShiftTypeId}`}
      controller={controller}
      myInstructorId={me.data?.instructorId ?? null}
      isMobile={isMobile}
      dayDate={dayDate}
      dayTab={dayTab}
      onDayTabChange={changeDayTab}
      analysisScope={analysisScope}
      onAnalysisScopeChange={setAnalysisScope}
      analysisPerson={analysisPerson}
      onSelectAnalysisPerson={selectAnalysisPerson}
      onAnalyzeCandidate={(person) => {
        selectAnalysisPerson(person);
        if (!personEntryActive) onPushPersonEntry();
      }}
      onPersonStaged={returnToPlacement}
      onOpenDay={(date) => {
        setDayTab('placement');
        onOpenDay(date);
      }}
      onChangeDay={(date) => {
        // 日が変わる前に履歴の目印は取り除かれる（戻ってから新しい日へ置換）。分析は開いたままにする
        if (personEntryActive) leavingEntryRef.current = true;
        onChangeDay(date);
      }}
      onExitDay={onExitDay}
    />
  );
}

type ShiftManagerContentProps = {
  controller: ReturnType<typeof useShiftManagerController>;
  myInstructorId: string | null;
  isMobile: boolean;
  dayDate: string | undefined;
  dayTab: ShiftDayTab;
  onDayTabChange: (tab: ShiftDayTab) => void;
  analysisScope: ShiftDayAnalysisScope;
  onAnalysisScopeChange: (scope: ShiftDayAnalysisScope) => void;
  analysisPerson: AnalysisPerson | null;
  onSelectAnalysisPerson: (person: AnalysisPerson) => void;
  onAnalyzeCandidate: (person: AnalysisPerson) => void;
  onPersonStaged: () => void;
  onOpenDay: (date: string) => void;
  onChangeDay: (date: string) => void;
  onExitDay: () => void;
};

/** シフト管理画面の表示と各編集コントロールを組み立てる。 */
function ShiftManagerContent({
  controller,
  myInstructorId,
  isMobile,
  dayDate,
  dayTab,
  onDayTabChange,
  analysisScope,
  onAnalysisScopeChange,
  analysisPerson,
  onSelectAnalysisPerson,
  onAnalyzeCandidate,
  onPersonStaged,
  onOpenDay,
  onChangeDay,
  onExitDay,
}: ShiftManagerContentProps) {
  const selectedCell = controller.selectedCell;
  const analysisHeadingRef = useRef<HTMLHeadingElement>(null);
  const [analysisOpened, setAnalysisOpened] = useState(true);
  const assignmentHeadingRef = useRef<HTMLHeadingElement>(null);
  const [analysisTab, setAnalysisTab] = useState<string | null>('month');
  const openAssignmentPanelWithAnalysis: typeof controller.openAssignmentPanel = (cell) => {
    controller.openAssignmentPanel(cell);
    setAnalysisTab((current) => (current === 'person' ? 'person' : 'slot'));
  };
  // 枠タブから抜ける。人に注目中は人別タブ、そうでなければ月全体タブへ戻す
  const leaveSlotTab = () => {
    setAnalysisTab((current) => (current === 'person' ? 'person' : 'month'));
  };
  const clearInstructor = () => {
    setFocusedInstructor(null);
    setAnalysisTab(controller.assignmentPanelOpened ? 'slot' : 'month');
  };
  const [focusedInstructor, setFocusedInstructor] = useState<{ id: string; name: string } | null>(
    null,
  );
  const publicationProps = {
    month: controller.month,
    departmentCode: controller.departmentCode,
    shiftTypeId: controller.activeShiftTypeId,
    shiftTypeName: controller.activeShiftTypeName ?? '',
    days: controller.days,
    shiftByCell: controller.shiftByCell,
    stagedCells: controller.stagedCells,
    stagedRequirements: controller.stagedRequirements,
    stagedPublications: controller.stagedPublications,
    statusByCell: controller.statusByCell,
    onToggle: controller.togglePublication,
    disabled:
      controller.autoAssignMode ||
      controller.isAutoAssigning ||
      controller.upsertMonthly.isPending ||
      !controller.monthly.data ||
      !controller.requirementsReady,
  };

  /**
   * 日の画面で別の日へ移る。同じ月なら URL を置換するだけで選択日が追従する。
   * 月をまたぐ場合は既存の確認経路を通し、確定したときだけ月・選択日・URL を揃える。
   */
  const changeDay = (date: string) => {
    if (date === dayDate || !isDayInSchedule(date)) return;
    const nextMonth = toMonth(date);
    if (nextMonth === controller.month) {
      onChangeDay(date);
      return;
    }
    controller.requestNavigation({
      type: 'month',
      nextMonth,
      selectedDate: date,
      onApplied: () => onChangeDay(date),
    });
  };

  if (dayDate !== undefined) {
    return (
      <>
        <ShiftDayView
          controller={controller}
          publicationProps={publicationProps}
          date={dayDate}
          tab={dayTab}
          onTabChange={onDayTabChange}
          analysisScope={analysisScope}
          onAnalysisScopeChange={onAnalysisScopeChange}
          analysisPerson={analysisPerson}
          onSelectAnalysisPerson={onSelectAnalysisPerson}
          onAnalyzeCandidate={onAnalyzeCandidate}
          onPersonStaged={onPersonStaged}
          onSelectDay={changeDay}
          onExit={onExitDay}
        />
        <ShiftManagerDialogs controller={controller} />
      </>
    );
  }

  const departmentLabel = getDepartmentAppearance(controller.departmentCode).label;

  return (
    <Stack gap="md" className={classes.managerStack}>
      <Box className={classes.managerHeader}>
        <Title order={2} className={classes.managerTitle}>
          {departmentLabel}のシフト管理
        </Title>
        <Select
          label="勤務種別"
          data={(controller.formData.data?.shiftTypes ?? []).map((type) => ({
            value: type.id,
            label: type.name,
          }))}
          value={controller.activeShiftTypeId || null}
          disabled={controller.isAutoAssigning || !controller.formData.data}
          allowDeselect={false}
          onChange={(value) => {
            if (value && value !== controller.activeShiftTypeId)
              controller.changeActiveShiftType(value);
          }}
          className={classes.managerShiftType}
          classNames={{ label: classes.managerShiftTypeLabel }}
        />
        {controller.formData.data && (
          <>
            <ShiftMonthNavigator
              month={controller.month}
              disabled={controller.isAutoAssigning}
              onMonthChange={(nextMonth) =>
                controller.requestNavigation({ type: 'month', nextMonth: toMonth(nextMonth) })
              }
            />
            {/* スマホでは今日・凡例の行をなくし、表示の見方を月切替の隣に置く */}
            <Box className={classes.managerKey}>
              <CalendarDisplayKey />
            </Box>
          </>
        )}
      </Box>

      {controller.formData.isLoading && (
        <Text c="dimmed" size="sm">
          読み込み中…
        </Text>
      )}
      {controller.formData.isError && <ErrorAlert>フォームデータの取得に失敗しました</ErrorAlert>}
      {controller.requirements.isError && (
        <ErrorAlert>
          {controller.requirements.error?.message ?? '必要人数の取得に失敗しました'}
        </ErrorAlert>
      )}
      {controller.monthly.isError && (
        <ErrorAlert>
          {controller.monthly.error?.message ?? '月次シフトの取得に失敗しました'}
        </ErrorAlert>
      )}

      {controller.formData.data && (
        <>
          {controller.isDirty &&
            (isMobile ? (
              <MobileListUnsavedBar controller={controller} />
            ) : (
              <UnsavedChangesBar
                count={controller.dirtyCount}
                description={
                  controller.hasOnlyStagedPublishedNotes
                    ? '公開済みの備考は、保存するとメンバーに表示されます'
                    : controller.hasStagedPublicationChanges
                      ? '保存すると、公開状態と公開中の内容の変更がメンバーに反映されます'
                      : '表示中の月の変更を下書きとして保存します。メンバーには公開されません'
                }
                loading={controller.upsertMonthly.isPending || controller.isAutoAssigning}
                saveLabel={controller.hasStagedPublicationChanges ? '変更を保存' : '下書きを保存'}
                extraActions={<AssignmentChangesControl controller={controller} />}
                onCancel={controller.resetStage}
                onSave={controller.saveMonthly}
              />
            ))}
          {controller.upsertMonthly.isError && (
            <ErrorAlert>
              {controller.upsertMonthly.error?.message ?? '保存に失敗しました'}
            </ErrorAlert>
          )}

          <Box
            className={classes.workspace}
            data-panel-opened={(!isMobile && controller.assignmentPanelOpened) || undefined}
          >
            <ShiftManagerCalendar
              controller={controller}
              publicationProps={publicationProps}
              myInstructorId={myInstructorId}
              focusedInstructor={focusedInstructor}
              onClearInstructor={clearInstructor}
              onSelectCell={
                isMobile ? (cell) => onOpenDay(cell.date) : openAssignmentPanelWithAnalysis
              }
              onDeselect={() => {
                controller.setAssignmentPanelOpened(false);
                leaveSlotTab();
              }}
            />

            {!isMobile && (
              <ShiftAssignmentForm
                controller={controller}
                publicationProps={publicationProps}
                headingRef={assignmentHeadingRef}
                focusedInstructorId={focusedInstructor?.id ?? null}
                onClose={() => {
                  controller.setAssignmentPanelOpened(false);
                  leaveSlotTab();
                }}
                onAnalyzeInstructor={(instructor) => {
                  if (focusedInstructor?.id === instructor.id) {
                    clearInstructor();
                  } else {
                    setFocusedInstructor(instructor);
                    setAnalysisTab('person');
                    setAnalysisOpened(true);
                    requestAnimationFrame(() => {
                      analysisHeadingRef.current?.focus({ preventScroll: true });
                      analysisHeadingRef.current?.scrollIntoView({ block: 'start' });
                    });
                  }
                }}
              />
            )}
          </Box>
          {!isMobile && (
            <ShiftAnalysis
              headingRef={analysisHeadingRef}
              opened={analysisOpened}
              onOpenedChange={setAnalysisOpened}
              tab={analysisTab}
              onTabChange={setAnalysisTab}
              month={controller.month}
              departmentCode={controller.departmentCode}
              shiftTypeName={controller.activeShiftTypeName ?? ''}
              activeShiftTypeId={controller.activeShiftTypeId}
              context={controller.autoAssignContext.data}
              operatingDays={controller.operatingDays}
              availabilities={controller.availabilities.data}
              reviewFailed={
                controller.autoAssignContext.isError ||
                controller.availabilities.isError ||
                controller.requirements.isError
              }
              nameById={controller.nameById}
              savedAssignments={controller.detailedAssignments.saved}
              stagedAssignments={controller.detailedAssignments.staged}
              days={controller.days}
              assignmentsByDay={controller.assignmentsByDay}
              assignmentsReady={controller.monthly.data !== undefined}
              staffingSummary={controller.staffingSummary}
              compositionByDay={controller.compositionByDay}
              navigationDisabled={controller.autoAssignMode || controller.isAutoAssigning}
              requiredByDay={controller.requiredByDay}
              selectedCell={controller.assignmentPanelOpened ? selectedCell : null}
              streakBaseDate={
                controller.assignmentPanelOpened ? (selectedCell?.date ?? null) : null
              }
              selectedDescription={
                controller.selectedStagedCell?.description ??
                controller.shiftByCell.get(
                  cellKey(selectedCell?.date ?? '', controller.activeShiftTypeId),
                )?.description ??
                ''
              }
              focusedInstructor={focusedInstructor}
              onClearInstructor={clearInstructor}
              onChangeDate={(date) =>
                openAssignmentPanelWithAnalysis({ date, shiftTypeId: controller.activeShiftTypeId })
              }
              onClearDate={() => {
                controller.setAssignmentPanelOpened(false);
                setAnalysisTab(focusedInstructor ? 'person' : 'month');
              }}
              onSelectInstructor={(person) => {
                setFocusedInstructor(person);
                setAnalysisTab('person');
              }}
              onInspectDate={(date) =>
                controller.openAssignmentPanel({
                  date,
                  shiftTypeId: controller.activeShiftTypeId,
                })
              }
              onSelectDate={(date) => {
                controller.openAssignmentPanel({ date, shiftTypeId: controller.activeShiftTypeId });
                setAnalysisTab('slot');
                requestAnimationFrame(() => {
                  assignmentHeadingRef.current?.focus({ preventScroll: true });
                  assignmentHeadingRef.current?.scrollIntoView({ block: 'start' });
                });
              }}
            />
          )}
        </>
      )}

      <WeatherAttribution />

      <ShiftManagerDialogs controller={controller} />
    </Stack>
  );
}
