import { useId } from 'react';

import {
  ActionIcon,
  Box,
  Checkbox,
  Group,
  Popover,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
} from '@mantine/core';
import { IconChartBar, IconMessage } from '@tabler/icons-react';

import { AppBadge } from '@/components/AppBadge';
import type { Availability } from '@/features/availabilities/schema';
import type { DepartmentCode } from '@/features/departments/schema';

import type { AvailableInstructor } from '../schema';
import dayClasses from './ShiftDayView.module.css';
import classes from './ShiftManager.module.css';

type InstructorCardProps = {
  readOnly: boolean;
  instructor: AvailableInstructor;
  departmentCode: DepartmentCode;
  checked: boolean;
  onToggle: () => void;
  /** 競合先（同日の別 Shift）の表示ラベル。未競合なら undefined */
  conflictLabel?: string | undefined;
  /** 総勤務日数（月外・保存済みの土台 + 当月・ライブ分の合算） */
  load: number;
  /** 候補プール全体のフェアシェア（総勤務日数の平均） */
  fairShareAverage: number;
  /** 候補プール内の |総勤務日数 − 平均| の最大値（偏差バーのスケール基準） */
  maxAbsDeviation: number;
  availability: Availability | undefined;
};

/**
 * 割り当て候補インストラクターの選択カード。
 * 勤務不可の申告があっても担当者の判断で選択できる。
 * 同日の別 Shift に割り当て済み（競合）かつ未チェックの場合は disabled にし、
 * 新規の二重割り当てを防ぐ（既存の割り当て解除はできるよう checked 時は除外）。
 */
export function InstructorCard({
  readOnly,
  instructor,
  departmentCode,
  checked,
  onToggle,
  conflictLabel,
  load,
  fairShareAverage,
  maxAbsDeviation,
  availability,
}: InstructorCardProps) {
  const isConflict = conflictLabel !== undefined;
  const isDisabled = readOnly || (isConflict && !checked);
  const descriptionId = useId();
  const qualificationId = useId();
  const hasNote = Boolean(availability?.note?.trim());

  return (
    <Checkbox.Card
      checked={checked}
      onClick={isDisabled ? undefined : onToggle}
      disabled={isDisabled}
      aria-label={instructor.displayName}
      aria-describedby={[qualificationId, hasNote || isConflict ? descriptionId : null]
        .filter(Boolean)
        .join(' ')}
      className={classes.instructorCard}
      h="100%"
    >
      <Stack gap={4}>
        <VisuallyHidden id={qualificationId}>
          対象資格:{' '}
          {instructor.certifications.map((certification) => certification.shortName).join('・') ||
            'なし'}
          {instructor.hasQualificationWarning ? '。資格外' : ''}
        </VisuallyHidden>
        <Group justify="space-between" gap="xs" wrap="nowrap" align="center">
          <Group gap="xs" wrap="nowrap" align="center" flex={1} miw={0}>
            <Checkbox.Indicator disabled={isDisabled} />
            <InstructorDetails instructor={instructor} departmentCode={departmentCode} />
          </Group>
          <WorkloadDeviationBar
            load={load}
            average={fairShareAverage}
            maxAbsDeviation={maxAbsDeviation}
          />
        </Group>
        {(hasNote || isConflict) && (
          <Stack id={descriptionId} gap={2} className={classes.candidateDetails}>
            {hasNote && (
              <Group gap={4} align="flex-start" wrap="nowrap" c="dimmed">
                <IconMessage
                  size={14}
                  stroke={1.75}
                  aria-hidden
                  style={{ flexShrink: 0, marginTop: 2 }}
                />
                <Text size="xs" c="dimmed" miw={0}>
                  <VisuallyHidden>コメント: </VisuallyHidden>
                  {availability?.note}
                </Text>
              </Group>
            )}
            {isConflict && <VisuallyHidden>同日配置済み: {conflictLabel}</VisuallyHidden>}
          </Stack>
        )}
      </Stack>
    </Checkbox.Card>
  );
}

/** 候補者の氏名・資格・注意を1行で表示し、長い情報は補足で確認できるようにする。 */
function InstructorDetails({
  instructor,
  departmentCode,
}: Pick<InstructorCardProps, 'instructor' | 'departmentCode'>) {
  const certifications = instructor.certifications.map((cert) => cert.shortName).join('・');

  return (
    <Group gap={4} wrap="nowrap" flex={1} miw={0}>
      <Tooltip
        label={[instructor.displayName, instructor.displayNameKana].filter(Boolean).join(' / ')}
        withArrow
      >
        <Text size="sm" fw={500} truncate flex={1} miw={0}>
          {instructor.displayName}
        </Text>
      </Tooltip>
      {certifications && (
        <Tooltip label={certifications} withArrow>
          <AppBadge
            kind="certification"
            muted
            departmentCode={departmentCode}
            size="xs"
            className={classes.candidateCertifications}
          >
            {certifications}
          </AppBadge>
        </Tooltip>
      )}
      {instructor.hasQualificationWarning && (
        <Text component="span" size="xs" c="yellow.8" style={{ flexShrink: 0 }}>
          資格外
        </Text>
      )}
    </Group>
  );
}

type CompactCandidateRowProps = Omit<InstructorCardProps, 'availability'> & {
  availability: Availability | undefined;
  onAnalyze: () => void;
};

/**
 * スマホの日の画面向けの候補者一行（約46px）。名前の吹き出しは出さず、メモはアイコンから読み、
 * 分析は44px角のボタンにする。選択・無効の判定は {@link InstructorCard} と同じ。
 */
export function CompactCandidateRow({
  readOnly,
  instructor,
  departmentCode,
  checked,
  onToggle,
  conflictLabel,
  load,
  fairShareAverage,
  maxAbsDeviation,
  availability,
  onAnalyze,
}: CompactCandidateRowProps) {
  const isConflict = conflictLabel !== undefined;
  const isDisabled = readOnly || (isConflict && !checked);
  const descriptionId = useId();
  const note = availability?.note?.trim();
  const certifications = instructor.certifications.map((cert) => cert.shortName).join('・');

  return (
    <Box className={dayClasses.candidateRow}>
      <Checkbox.Card
        checked={checked}
        onClick={isDisabled ? undefined : onToggle}
        disabled={isDisabled}
        aria-label={instructor.displayName}
        aria-describedby={descriptionId}
        className={dayClasses.candidateCard}
      >
        <Group gap={10} wrap="nowrap" align="center" h="100%">
          <Checkbox.Indicator disabled={isDisabled} size={22} radius={5} />
          <Text fw={500} truncate flex={1} miw={0} className={dayClasses.candidateName}>
            {instructor.displayName}
          </Text>
          {certifications && (
            <AppBadge
              kind="certification"
              muted
              departmentCode={departmentCode}
              size="xs"
              className={classes.candidateCertifications}
            >
              {certifications}
            </AppBadge>
          )}
          {instructor.hasQualificationWarning && (
            <Text component="span" size="xs" c="yellow.8" style={{ flexShrink: 0 }}>
              資格外
            </Text>
          )}
          <WorkloadDeviationBar
            load={load}
            average={fairShareAverage}
            maxAbsDeviation={maxAbsDeviation}
            withTooltip={false}
          />
        </Group>
        <VisuallyHidden id={descriptionId}>
          対象資格: {certifications || 'なし'}
          {instructor.hasQualificationWarning ? '。資格外' : ''}
          {note ? `。コメント: ${note}` : ''}
          {isConflict ? `。同日配置済み: ${conflictLabel}` : ''}
        </VisuallyHidden>
      </Checkbox.Card>
      {note && (
        <Popover width={240} position="bottom-end" withArrow shadow="md">
          <Popover.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              className={dayClasses.touchIcon}
              aria-label={`${instructor.displayName}のメモ`}
            >
              <IconMessage size={18} stroke={1.75} aria-hidden />
            </ActionIcon>
          </Popover.Target>
          <Popover.Dropdown>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {note}
            </Text>
          </Popover.Dropdown>
        </Popover>
      )}
      <ActionIcon
        variant="subtle"
        color="gray"
        className={dayClasses.analysisButton}
        aria-label={`${instructor.displayName}の分析を表示`}
        onClick={onAnalyze}
      >
        <IconChartBar size={22} stroke={1.75} aria-hidden />
      </ActionIcon>
    </Box>
  );
}

type WorkloadDeviationBarProps = {
  /** 総勤務日数（月外・保存済みの土台 + 当月・ライブ分の合算） */
  load: number;
  average: number;
  maxAbsDeviation: number;
  /** 吹き出しで詳細を出すか。スマホの日の画面では出さない。 */
  withTooltip?: boolean;
};

/**
 * 総勤務日数の対プール平均偏差を表す横バー。中央 = 平均（偏差 0）。
 * 平均未満は中央から左へ teal、平均超過は中央から右へ orange を伸ばし、
 * 「誰がプール平均よりどれだけ下振れ/上振れしているか」を一目で示す。
 * ステージ中の未保存編集も load に即座に反映されるため、割り当てを変えるたびに動く。
 */
function WorkloadDeviationBar({
  load,
  average,
  maxAbsDeviation,
  withTooltip = true,
}: WorkloadDeviationBarProps) {
  const deviation = load - average;
  const pct = maxAbsDeviation === 0 ? 0 : (Math.abs(deviation) / maxAbsDeviation) * 50;
  const isUnder = deviation <= 0;
  const tooltip = `総 ${load}日（平均 ${average.toFixed(1)}日 / 平均比 ${deviation >= 0 ? '+' : ''}${deviation.toFixed(1)}日）`;

  const bar = (
    <Box pos="relative" w={40} h={8} bg="gray.2" bdrs={4} className={classes.deviationBarTrack}>
      <Box pos="absolute" top={0} bottom={0} left="50%" w={1} bg="gray.5" />
      <Box
        pos="absolute"
        top={0}
        bottom={0}
        w={`${pct}%`}
        bg={isUnder ? 'teal.5' : 'orange.5'}
        {...(isUnder ? { right: '50%' } : { left: '50%' })}
        bdrs={4}
      />
    </Box>
  );
  return withTooltip ? (
    <Tooltip label={tooltip} withArrow>
      {bar}
    </Tooltip>
  ) : (
    bar
  );
}
