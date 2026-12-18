import { useState, type ReactNode } from 'react';

import {
  Accordion,
  Box,
  Group,
  RingProgress,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
} from '@mantine/core';

import { ErrorAlert } from '@/components/AppAlert';
import { AppButton } from '@/components/AppButton';
import { AvailabilityStatusControl } from '@/features/availabilities/components/AvailabilityStatusControl';
import { useAvailabilityStatus } from '@/features/availabilities/queries';
import { AvailabilityRequestDialog } from '@/features/availability-requests/components/AvailabilityRequestDialog';
import { useAvailabilityRequest } from '@/features/availability-requests/queries';
import { isDeadlinePassed } from '@/features/availability-requests/request-dates';
import { scheduleToday } from '@/lib/schedule-date-range';

import { monthLastDate } from './shift-manager-utils';
import {
  buildPublicationDays,
  countStaffingDays,
  describePublicationProgress,
  formatMonthDay,
  hasUnsavedMonthChanges,
  SHIFT_WORKFLOW_DESCRIPTIONS,
  summarizePublicationProgress,
} from './shift-workflow';
import calendarClasses from './ShiftManager.module.css';
import { MonthlyPublicationControl, type PublicationScopeProps } from './ShiftPublicationControls';
import classes from './ShiftWorkflowStatus.module.css';
import type { useShiftManagerController } from './useShiftManagerController';

type Controller = ReturnType<typeof useShiftManagerController>;

type Props = {
  controller: Controller;
  publicationProps: PublicationScopeProps;
};

/** アコーディオンの唯一の項目の値。 */
const ITEM_VALUE = 'workflow-status';

/** 取得前・取得失敗のときに、数字の代わりに出す印。 */
const PLACEHOLDER = '–';

/** 閉じた状態の1項目に出す、リングの進捗（0〜100）と数字。 */
type Metric = { percent: number; value: string };

/** 進捗リングに使う割合（%）。母数が0なら空にする。 */
function toPercent(count: number, total: number): number {
  return total > 0 ? (count / total) * 100 : 0;
}

/**
 * 部門選択後のシフト管理で、希望・配置・公開の状況を1行にまとめ、開くと各ステップの説明と操作を並べる。
 * 初期は閉じる。自動配置中は一時的に閉じ、キャンセル時は元の開閉状態に戻す。
 *
 * 希望は部門の回答依頼（月に依存しない）、配置は表示中の状態（未保存を含む）、
 * 公開は保存済みの状態で集計する。
 */
export function ShiftWorkflowStatus({ controller, publicationProps }: Props) {
  const locked = controller.autoAssignMode || controller.isAutoAssigning;

  const { request, requestData, expired, answerFailed, noAnswerTargets, unansweredCount, collect } =
    useCollectProgress(controller.departmentCode);
  const { staffing, assign, publish, suggestedThrough, publicationStatus, hasUnsaved } =
    summarizeMonthlyWorkflow(controller);

  return (
    <>
      {request.isError && <ErrorAlert mb="xs">{request.error.message}</ErrorAlert>}
      <Accordion
        chevronPosition="right"
        value={controller.workflowExpanded && !locked ? ITEM_VALUE : null}
        onChange={(value) => controller.setWorkflowExpanded(value === ITEM_VALUE)}
        classNames={{
          root: classes.root,
          item: classes.item,
          control: classes.control,
          label: classes.label,
          chevron: classes.chevron,
          content: classes.content,
        }}
      >
        <Accordion.Item value={ITEM_VALUE}>
          <Accordion.Control disabled={locked} aria-label="希望・配置・公開の状況">
            <Box className={classes.summary}>
              <SummaryItem label="希望" metric={collect} />
              <SummaryItem
                label="配置"
                metric={assign}
                attention={staffing !== null && staffing.short > 0}
              />
              <SummaryItem label="公開" metric={publish} />
            </Box>
          </Accordion.Control>
          <Accordion.Panel>
            <CollectStep
              controller={controller}
              requestLoaded={request.data !== undefined}
              requestFailed={request.isError}
              request={requestData}
              expired={expired}
              answerFailed={answerFailed}
              noAnswerTargets={noAnswerTargets}
              unansweredCount={unansweredCount}
            />
            <AssignStep
              controller={controller}
              staffing={staffing}
              failed={controller.requirements.isError || controller.monthly.isError}
              onStartAutoAssign={controller.startAutoAssign}
            />
            <PublishStep
              status={publicationStatus}
              label={
                suggestedThrough ? `${formatMonthDay(suggestedThrough)}まで公開` : '公開範囲を変更'
              }
              suggestedThrough={suggestedThrough}
              publicationProps={{
                ...publicationProps,
                // 未保存の変更があるときは、保存後に公開できるよう公開ボタンを無効にする
                disabled: publicationProps.disabled || hasUnsaved,
              }}
            />
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </>
  );
}

/** 部門の回答依頼と、依頼期間に対する回答状況を集計する。 */
function useCollectProgress(departmentCode: Controller['departmentCode']) {
  const request = useAvailabilityRequest(departmentCode);
  const requestData = request.data?.request ?? null;
  const expired =
    requestData !== null && isDeadlinePassed(requestData.deadlineDate, scheduleToday());
  // 締切後も催促に使うため、依頼がある間は依頼期間の回答状況を数える（空の期間ではクエリを実行しない）
  const answerStatus = useAvailabilityStatus(
    departmentCode,
    requestData?.startDate ?? '',
    requestData?.endDate ?? '',
  );

  const answeredCount = answerStatus.data
    ? answerStatus.data.instructors.filter((person) => person.unansweredCount === 0).length
    : null;
  const totalCount = answerStatus.data?.instructors.length ?? null;
  const unansweredCount =
    answeredCount !== null && totalCount !== null ? totalCount - answeredCount : null;

  const collect = resolveCollectMetric({
    loaded: request.data !== undefined,
    failed: request.isError,
    hasRequest: requestData !== null,
    expired,
    answered: answeredCount,
    total: totalCount,
  });

  return {
    request,
    requestData,
    expired,
    answerFailed: requestData !== null && answerStatus.isError,
    noAnswerTargets: answerStatus.data?.countFrom === null,
    unansweredCount,
    collect,
  };
}

/** 表示月の配置と、保存済みデータに基づく公開状況を集計する。 */
function summarizeMonthlyWorkflow(controller: Controller) {
  const dayCount = controller.days.length;
  const staffing =
    controller.requiredByDay && controller.monthly.data
      ? countStaffingDays(controller.days, controller.requiredByDay, controller.assignmentsByDay)
      : null;

  const publicationReady = controller.monthly.data !== undefined && controller.requirementsReady;
  const publication = publicationReady
    ? summarizePublicationProgress(
        buildPublicationDays({
          days: controller.days,
          shiftTypeId: controller.activeShiftTypeId,
          shiftByCell: controller.shiftByCell,
          savedRequirements: controller.savedRequirements,
        }),
      )
    : null;
  const hasUnsaved = hasUnsavedMonthChanges(
    controller.days,
    controller.activeShiftTypeId,
    controller.stagedCells,
    controller.stagedRequirements,
  );

  const assign: Metric = staffing
    ? {
        percent: toPercent(staffing.fulfilled, dayCount),
        value: `${staffing.fulfilled}/${dayCount}`,
      }
    : { percent: 0, value: PLACEHOLDER };
  const publish: Metric = publication
    ? {
        percent: toPercent(publication.publishedCount, dayCount),
        value: `${publication.publishedCount}/${dayCount}`,
      }
    : { percent: 0, value: PLACEHOLDER };

  const publicationStatus = publication
    ? describePublicationProgress(publication, hasUnsaved)
    : controller.requirements.isError || controller.monthly.isError
      ? '公開状況を取得できませんでした'
      : '集計中…';

  return {
    staffing,
    assign,
    publish,
    suggestedThrough: publication?.publishableThrough ?? null,
    publicationStatus,
    hasUnsaved,
  };
}

/** 閉じた状態の希望の項目を決める。依頼がなければ「募集なし」、締切後は「締切済み」。 */
function resolveCollectMetric({
  loaded,
  failed,
  hasRequest,
  expired,
  answered,
  total,
}: {
  loaded: boolean;
  failed: boolean;
  hasRequest: boolean;
  expired: boolean;
  answered: number | null;
  total: number | null;
}): Metric {
  // 依頼の取得に失敗・未完了のときに、未募集として見せない
  if (failed || !loaded) return { percent: 0, value: PLACEHOLDER };
  if (!hasRequest) return { percent: 0, value: '募集なし' };
  // 締切後の未入力は勤務可として扱うため、リングは満たす
  if (expired) return { percent: 100, value: '締切済み' };
  if (answered === null || total === null) return { percent: 0, value: PLACEHOLDER };
  return { percent: toPercent(answered, total), value: `${answered}/${total}` };
}

/** 閉じた状態の1項目（小さな進捗リング、ラベル、数字）。色は3項目とも同じにする。 */
function SummaryItem({
  label,
  metric,
  attention = false,
}: {
  label: string;
  metric: Metric;
  attention?: boolean;
}) {
  return (
    <span className={classes.metric}>
      <RingProgress
        size={20}
        thickness={3}
        sections={[{ value: metric.percent, color: 'accent.4' }]}
        rootColor="brand.0"
        className={classes.ring}
        aria-hidden
      />
      <span className={classes.metricText}>
        <span className={classes.metricLabel}>
          {label}
          {attention && (
            <>
              <i className={classes.attention} aria-hidden />
              <VisuallyHidden>不足あり</VisuallyHidden>
            </>
          )}
        </span>
        <span className={classes.metricValue} data-attention={attention || undefined}>
          {metric.value}
        </span>
      </span>
    </span>
  );
}

/** ステップ共通の枠。見出し → いまの状況 → 説明 → 操作ボタンの順に並べる。 */
function Step({
  index,
  title,
  status,
  description,
  children,
}: {
  index: number;
  title: string;
  status: ReactNode;
  description: string;
  children: ReactNode;
}) {
  return (
    <Stack gap={6} className={classes.step} role="group" aria-label={title}>
      <Group gap="xs" wrap="nowrap">
        <span className={classes.stepNumber} aria-hidden>
          {index}
        </span>
        <Text component="h3" size="sm" fw={600} m={0}>
          {title}
        </Text>
      </Group>
      <Text size="sm">{status}</Text>
      <Text size="xs" c="dimmed" className={classes.description}>
        {description}
      </Text>
      <Group gap="xs">{children}</Group>
    </Stack>
  );
}

type CollectStepProps = {
  controller: Controller;
  requestLoaded: boolean;
  requestFailed: boolean;
  request: NonNullable<ReturnType<typeof useAvailabilityRequest>['data']>['request'];
  expired: boolean;
  answerFailed: boolean;
  noAnswerTargets: boolean;
  unansweredCount: number | null;
};

/** 1. 希望を集める。回答依頼の状況と、回答状況・募集の作成/編集の入口。 */
function CollectStep({
  controller,
  requestLoaded,
  requestFailed,
  request,
  expired,
  answerFailed,
  noAnswerTargets,
  unansweredCount,
}: CollectStepProps) {
  const [dialogOpened, setDialogOpened] = useState(false);
  const period = request
    ? { from: request.startDate, to: request.endDate }
    : { from: `${controller.month}-01`, to: monthLastDate(controller.month) };
  // 依頼がなければ表示月を対象にして、旧機能（月の回答状況）への入口を保つ
  const periodLabel = request
    ? `${formatMonthDay(request.startDate)}〜${formatMonthDay(request.endDate)}`
    : `${Number(controller.month.slice(0, 4))}年${Number(controller.month.slice(5, 7))}月`;

  const answered = answerFailed
    ? '未回答の人数を取得できませんでした'
    : noAnswerTargets
      ? '集計対象の日なし'
      : unansweredCount === null
        ? '未回答の人数を確認中'
        : `未回答 ${unansweredCount}名`;

  let status: string;
  if (requestFailed) status = '回答依頼を取得できませんでした';
  else if (!requestLoaded) status = '読み込み中…';
  else if (!request) status = '募集していません';
  else if (expired) status = `${periodLabel}・締切済み・${answered}`;
  else
    status = `${periodLabel} を募集中・締切 ${formatMonthDay(request.deadlineDate)}・${answered}`;

  return (
    <Step
      index={1}
      title="希望を集める"
      status={status}
      description={SHIFT_WORKFLOW_DESCRIPTIONS.collect}
    >
      <AvailabilityStatusControl
        departmentCode={controller.departmentCode}
        from={period.from}
        to={period.to}
        periodLabel={periodLabel}
        disabled={!requestLoaded}
      />
      <AppButton
        intent="secondary"
        size="xs"
        disabled={!requestLoaded}
        onClick={() => setDialogOpened(true)}
      >
        {request ? '募集を編集' : '募集を作成'}
      </AppButton>
      <AvailabilityRequestDialog
        opened={dialogOpened}
        departmentCode={controller.departmentCode}
        request={request}
        onClose={() => setDialogOpened(false)}
      />
    </Step>
  );
}

/** 2. 配置する。充足・不足・必要人数未設定の日数と、一括設定・自動割当の入口。 */
function AssignStep({
  controller,
  staffing,
  failed,
  onStartAutoAssign,
}: {
  controller: Controller;
  staffing: ReturnType<typeof countStaffingDays> | null;
  failed: boolean;
  onStartAutoAssign: () => void;
}) {
  let status: ReactNode;
  if (!staffing) {
    status = failed ? '配置の状況を取得できませんでした' : '集計中…';
  } else {
    // 0日の区分は省く。不足の日数は注意色にする
    const parts: ReactNode[] = [];
    if (staffing.fulfilled > 0) parts.push(`充足 ${staffing.fulfilled}日`);
    if (staffing.short > 0) {
      parts.push(
        <span key="short" className={classes.shortage}>
          不足 {staffing.short}日
        </span>,
      );
    }
    if (staffing.unset > 0) parts.push(`必要人数未設定 ${staffing.unset}日`);
    status = parts.flatMap((part, index) => (index === 0 ? [part] : ['・', part]));
  }

  return (
    <Step
      index={2}
      title="配置する"
      status={status}
      description={SHIFT_WORKFLOW_DESCRIPTIONS.assign}
    >
      <AppButton
        intent="secondary"
        size="xs"
        disabled={!controller.requirementsReady}
        onClick={() => controller.setBulkModalOpened(true)}
      >
        必要人数を一括設定
      </AppButton>
      {/* disabled のボタンはホバーを受けないため、Tooltip はラッパー要素に付ける */}
      <Tooltip
        label="必要人数が設定された日がありません"
        disabled={!controller.hasNoAutoAssignSelectableDates}
        withArrow
      >
        <Box>
          <AppButton
            intent="secondary"
            size="xs"
            className={calendarClasses.autoAssignEntry}
            leftSection={
              <span className={calendarClasses.autoAssignEntrySparkle} aria-hidden="true">
                ✦
              </span>
            }
            disabled={!controller.requirementsReady || controller.hasNoAutoAssignSelectableDates}
            onClick={onStartAutoAssign}
          >
            <span className={calendarClasses.autoAssignEntryText}>自動配置</span>
          </AppButton>
        </Box>
      </Tooltip>
    </Step>
  );
}

/** 3. 公開する。公開済みの範囲と公開できる範囲、月次公開ダイアログの入口。 */
function PublishStep({
  status,
  label,
  suggestedThrough,
  publicationProps,
}: {
  status: string;
  label: string;
  suggestedThrough: string | null;
  publicationProps: PublicationScopeProps;
}) {
  return (
    <Step
      index={3}
      title="公開する"
      status={status}
      description={SHIFT_WORKFLOW_DESCRIPTIONS.publish}
    >
      {/* 取得前は publicationProps.disabled がボタンを無効にする */}
      <MonthlyPublicationControl
        {...publicationProps}
        label={label}
        suggestedThrough={suggestedThrough}
      />
    </Step>
  );
}
