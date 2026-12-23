import { Box, Select, Tabs, Text } from '@mantine/core';
import { IconChevronDown, IconChevronLeft } from '@tabler/icons-react';

import { ErrorAlert } from '@/components/AppAlert';
import { AppButton } from '@/components/AppButton';
import type { Availability } from '@/features/availabilities/schema';
import { getDepartmentAppearance } from '@/features/departments/appearance';

import { AssignmentPanel } from './AssignmentPanel';
import { MobileDayUnsavedBar } from './MobileDayUnsavedBar';
import { cellKey, isPublishedCell } from './shift-manager-utils';
import { ShiftDayAnalysis, type ShiftDayAnalysisScope } from './ShiftDayAnalysis';
import type { AnalysisPerson } from './ShiftDayPersonAnalysis';
import classes from './ShiftDayView.module.css';
import { ShiftDayWeek } from './ShiftDayWeek';
import { ShiftPublicationControls, type PublicationScopeProps } from './ShiftPublicationControls';
import type { useShiftManagerController } from './useShiftManagerController';

/** 勤務申告が未取得のときに渡す、参照の安定した空配列。 */
const NO_AVAILABILITIES: Availability[] = [];

/** 日の画面のタブ。配置か分析。 */
export type ShiftDayTab = 'placement' | 'analysis';

type Props = {
  controller: ReturnType<typeof useShiftManagerController>;
  publicationProps: PublicationScopeProps;
  /** 開いている日（URL の日）。 */
  date: string;
  tab: ShiftDayTab;
  onTabChange: (tab: ShiftDayTab) => void;
  analysisScope: ShiftDayAnalysisScope;
  onAnalysisScopeChange: (scope: ShiftDayAnalysisScope) => void;
  /** 人別分析で選んでいる人。未選択は null。 */
  analysisPerson: AnalysisPerson | null;
  /** 配置済みの行・人ごとの配置日数から人別分析を開く。履歴は積まない。 */
  onSelectAnalysisPerson: (person: AnalysisPerson) => void;
  /** 候補者の分析アイコンから人別分析を開く。戻る操作で配置へ戻れるよう履歴を1件積む。 */
  onAnalyzeCandidate: (person: AnalysisPerson) => void;
  /** 人別分析で配置・解除したあと、配置タブへ戻る。 */
  onPersonStaged: () => void;
  /** 週や分析から別の日へ移る。月をまたぐ場合の確認は呼び出し側が担う。 */
  onSelectDay: (date: string) => void;
  /** 一覧へ戻る。 */
  onExit: () => void;
};

/**
 * スマホ（48em 未満）の日の画面。選択日の配置と分析を、一覧との往復なしで続けて操作する。
 * アプリのヘッダーと下部ナビゲーションは隠し、部門・勤務種別・日付の週・配置｜分析を上部にまとめる。
 */
export function ShiftDayView({
  controller,
  publicationProps,
  date,
  tab,
  onTabChange,
  analysisScope,
  onAnalysisScopeChange,
  analysisPerson,
  onSelectAnalysisPerson,
  onAnalyzeCandidate,
  onPersonStaged,
  onSelectDay,
  onExit,
}: Props) {
  const shiftTypeId = controller.activeShiftTypeId;
  const published = isPublishedCell(controller.shiftByCell, cellKey(date, shiftTypeId));
  // 表示中の日に未保存の変更があると、保存するまで公開できない
  const unsaved =
    controller.stagedCells.has(cellKey(date, shiftTypeId)) ||
    controller.stagedRequirements.has(cellKey(date, shiftTypeId));
  // 選択状態が URL の日に追いつく前は、別の日の編集内容を見せない
  const ready = controller.selectedCell?.date === date;

  const shiftTypes = controller.formData.data?.shiftTypes ?? [];
  const activeShiftTypeName = shiftTypes.find((type) => type.id === shiftTypeId)?.name ?? '';

  return (
    <Box className={classes.dayView} data-shift-day-view data-tab={tab}>
      <Box className={classes.dayHeader}>
        <AppButton
          intent="tertiary"
          className={classes.backButton}
          leftSection={<IconChevronLeft size={20} aria-hidden />}
          onClick={onExit}
        >
          一覧
        </AppButton>
        <Box className={classes.contextColumn}>
          <Text className={classes.contextMonth}>
            {Number(controller.month.slice(0, 4))}年{Number(controller.month.slice(5))}月
          </Text>
          <Box className={classes.contextRow}>
            <span className={classes.contextDepartment}>
              {getDepartmentAppearance(controller.departmentCode).label}・
            </span>
            <Select
              aria-label="勤務種別"
              variant="unstyled"
              size="xs"
              data={shiftTypes.map((type) => ({ value: type.id, label: type.name }))}
              value={shiftTypeId || null}
              disabled={controller.isAutoAssigning || !controller.formData.data}
              allowDeselect={false}
              // 文字だけの見た目にするため、選択中の種別名の長さに入力欄の幅を合わせる
              w={`${Math.max(activeShiftTypeName.length, 1) * 13 + 20}px`}
              className={classes.contextSelect}
              comboboxProps={{ width: 240 }}
              rightSectionWidth={14}
              rightSection={<IconChevronDown size={12} className={classes.contextChevron} />}
              classNames={{ input: classes.contextInput }}
              onChange={(value) => {
                if (value && value !== shiftTypeId) controller.changeActiveShiftType(value);
              }}
            />
          </Box>
        </Box>
      </Box>
      <ShiftDayWeek
        date={date}
        month={controller.month}
        requiredByDay={controller.requiredByDay}
        assignmentsByDay={controller.assignmentsByDay}
        assignmentsReady={controller.monthly.data !== undefined}
        disabled={controller.isAutoAssigning}
        onSelectDay={onSelectDay}
      />

      {controller.formData.isLoading && (
        <Text c="dimmed" size="sm" className={classes.statusMessage}>
          読み込み中…
        </Text>
      )}
      {controller.formData.isError && (
        <Box className={classes.statusMessage}>
          <ErrorAlert>フォームデータの取得に失敗しました</ErrorAlert>
        </Box>
      )}
      {controller.requirements.isError && (
        <Box className={classes.statusMessage}>
          <ErrorAlert>
            {controller.requirements.error?.message ?? '必要人数の取得に失敗しました'}
          </ErrorAlert>
        </Box>
      )}
      {controller.monthly.isError && (
        <Box className={classes.statusMessage}>
          <ErrorAlert>
            {controller.monthly.error?.message ?? '月次シフトの取得に失敗しました'}
          </ErrorAlert>
        </Box>
      )}
      {controller.upsertMonthly.isError && (
        <Box className={classes.statusMessage}>
          <ErrorAlert>{controller.upsertMonthly.error?.message ?? '保存に失敗しました'}</ErrorAlert>
        </Box>
      )}

      {controller.formData.data && (
        <Tabs
          value={tab}
          onChange={(value) => onTabChange(value === 'analysis' ? 'analysis' : 'placement')}
        >
          <Tabs.List grow className={classes.tabsList}>
            <Tabs.Tab value="placement" className={classes.tab}>
              配置
            </Tabs.Tab>
            <Tabs.Tab value="analysis" className={classes.tab}>
              分析
            </Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="placement">
            {published && (
              <Text size="sm" c="dimmed" className={classes.statusMessage}>
                公開済みの配置と必要人数を変更するには、公開を取り消してください。
              </Text>
            )}
            {ready && (
              <Box
                component="fieldset"
                disabled={controller.isAutoAssigning}
                style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
              >
                <AssignmentPanel
                  key={`${date}-${controller.departmentCode}-${shiftTypeId}`}
                  compact
                  readOnly={published}
                  date={date}
                  departmentCode={controller.departmentCode}
                  shiftTypeId={shiftTypeId}
                  stagedCell={controller.stagedCells.get(cellKey(date, shiftTypeId))}
                  onStageChange={(next) => controller.stageCell(cellKey(date, shiftTypeId), next)}
                  requirementsReady={controller.requirementsReady}
                  requiredCount={controller.selectedRequiredCount}
                  onRequiredCountChange={(value) =>
                    controller.stageRequirement(date, shiftTypeId, value)
                  }
                  onRegisterInstructorNames={controller.registerInstructorNames}
                  conflictLabelById={controller.conflictLabelById}
                  currentMonthWorkDays={controller.currentMonthWorkDays}
                  availabilities={controller.availabilities.data ?? NO_AVAILABILITIES}
                  focusedInstructorId={null}
                  onAnalyzeInstructor={onAnalyzeCandidate}
                  publicationNote={
                    unsaved && !published ? '一覧で保存すると公開できます' : undefined
                  }
                  publicationSlot={
                    <ShiftPublicationControls
                      key={`single:${date}:${controller.departmentCode}:${shiftTypeId}`}
                      {...publicationProps}
                      date={date}
                      compact
                    />
                  }
                />
              </Box>
            )}
          </Tabs.Panel>
          <Tabs.Panel value="analysis">
            <ShiftDayAnalysis
              controller={controller}
              date={date}
              scope={analysisScope}
              onScopeChange={onAnalysisScopeChange}
              person={analysisPerson}
              onSelectPerson={onSelectAnalysisPerson}
              onPersonStaged={onPersonStaged}
              onSelectReviewDate={(reviewDate) => {
                onSelectDay(reviewDate);
                onTabChange('placement');
              }}
            />
          </Tabs.Panel>
        </Tabs>
      )}

      {controller.isDirty && <MobileDayUnsavedBar controller={controller} />}
    </Box>
  );
}
