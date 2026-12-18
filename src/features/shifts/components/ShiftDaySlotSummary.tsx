import { Box, Stack, Text } from '@mantine/core';

import type { FrameComposition } from '../qualification-composition';
import type { AssignmentReviewDay } from './assignment-review';
import { AssignmentReviewIssues } from './AssignmentReviewIssues';
import classes from './ShiftDayView.module.css';

type Props = {
  review: AssignmentReviewDay | undefined;
  assigned: readonly { id: string; name: string }[];
  required: number | null;
  /** 必要人数を取得済みか。未取得の間は充足の説明を出さない。 */
  requirementsReady: boolean;
  composition: FrameComposition | undefined;
  /** 配置者ID → 当月の勤務で数えた「N日目」。正確に求められない間は null。 */
  workOrdinalById: ReadonlyMap<string, number> | null;
  description: string;
  /** 配置済みの人を押して、その人の分析を開く。 */
  onSelectPerson: (person: { id: string; name: string }) => void;
  /** 自動配置の実行中など、分析への移動を止めるとき。 */
  navigationDisabled: boolean;
};

/**
 * スマホの日の画面で、選択日の枠を要確認・資格構成・配置済み・備考に分けて示す。
 * 人数は配置済みの見出しに一度だけ出し、人数不足の要確認と重ねない。
 */
export function ShiftDaySlotSummary({
  review,
  assigned,
  required,
  requirementsReady,
  composition,
  workOrdinalById,
  description,
  onSelectPerson,
  navigationDisabled,
}: Props) {
  const issues = review?.issues ?? [];
  const hasShortage = issues.some((issue) => issue.kind === 'shortage');
  return (
    <Stack gap="sm">
      {issues.length > 0 && (
        <Box className={classes.reviewBand} role="status">
          <Text className={classes.reviewBandTitle}>要確認 {issues.length}件</Text>
          <AssignmentReviewIssues issues={issues} />
        </Box>
      )}
      {composition && !composition.requirementUnset && (
        <Box className={classes.slotCard}>
          <Text className={classes.slotCardTitle}>資格構成</Text>
          <ul className={classes.slotRows}>
            {composition.rankBreakdown.map((rank) => (
              <li key={rank.tierRank} className={classes.slotRow}>
                <span>{rank.certificationNames.join('・')}</span>
                <span className={classes.slotRowValue}>{rank.count}名</span>
              </li>
            ))}
            {composition.outOfRequirementNames.length > 0 && (
              <li className={classes.slotRow}>
                <span>要件外</span>
                <span className={classes.slotRowValue}>
                  {composition.outOfRequirementNames.length}名
                </span>
              </li>
            )}
          </ul>
        </Box>
      )}
      {composition?.requirementUnset && (
        <Box className={classes.slotCard}>
          <Text className={classes.slotCardTitle}>資格構成</Text>
          <Text size="sm" c="dimmed">
            必要資格未設定
          </Text>
        </Box>
      )}
      <Box className={classes.slotCard}>
        <Box className={classes.slotCardHead}>
          <Text className={classes.slotCardTitle}>配置済み</Text>
          {!hasShortage && requirementsReady && (
            <Text size="xs" c="dimmed">
              {required === null
                ? `${assigned.length}名（必要人数未設定）`
                : `${assigned.length}/${required}名`}
            </Text>
          )}
        </Box>
        {assigned.length === 0 ? (
          <Text size="sm" c="dimmed">
            未配置
          </Text>
        ) : (
          <ul className={classes.slotRows}>
            {assigned.map((person) => {
              const ordinal = workOrdinalById?.get(person.id);
              return (
                <li key={person.id}>
                  <button
                    type="button"
                    className={`${classes.personRowButton} ${classes.slotRow} ${classes.slotRowButton}`}
                    aria-label={`${person.name}の分析を表示`}
                    disabled={navigationDisabled}
                    onClick={() => onSelectPerson({ id: person.id, name: person.name })}
                  >
                    <span>{person.name}</span>
                    {ordinal !== undefined && (
                      <span className={classes.slotRowNote}>今月 {ordinal}日目</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Box>
      {description.trim() && (
        <Text size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>
          備考：{description}
        </Text>
      )}
    </Stack>
  );
}
