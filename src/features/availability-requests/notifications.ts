import { DEPARTMENT_LABELS, type DepartmentCode } from '@/features/departments/schema';
import type { NotificationInput } from '@/features/notifications/schema';
import { JST_OFFSET_MS, parseDate } from '@/lib/date';

/** 通知の出来事の段階。依頼の作成と、締切3日前・前日の催促。 */
export type AvailabilityRequestNotificationStage = 'created' | 'd3' | 'd1';

/** 1日のミリ秒。 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** YYYY-MM-DD を表示用の YYYY/MM/DD にする。 */
function formatDisplayDate(date: string): string {
  return date.replaceAll('-', '/');
}

/**
 * 部門ごとの通知の置き換えキー。同じユーザー・部門の作成通知と催促通知を、新しい出来事で置き換える。
 *
 * @param departmentCode - 回答依頼の部門
 */
export function availabilityRequestReplaceKey(departmentCode: DepartmentCode): string {
  return `availability-request:${departmentCode}`;
}

/**
 * 依頼 ID と段階から出来事のキーを作る。再依頼は ID が変わるため別の出来事になる。
 *
 * @param requestId - 回答依頼の ID
 * @param stage - 通知の段階
 */
export function availabilityRequestEventKey(
  requestId: string,
  stage: AvailabilityRequestNotificationStage,
): string {
  return `availability-request:v1:${requestId}:${stage}`;
}

/**
 * 通知の期限。締切日の翌日の日本時間0時（締切日いっぱいは表示し、翌日0時に期限切れ）。
 *
 * @param deadlineDate - 締切日（YYYY-MM-DD）
 */
export function availabilityRequestNotificationExpiresAt(deadlineDate: string): Date {
  return new Date(parseDate(deadlineDate).getTime() + DAY_MS - JST_OFFSET_MS);
}

/** 通知の元になる依頼の内容。日付は YYYY-MM-DD。 */
export type AvailabilityRequestNotificationSource = {
  requestId: string;
  departmentCode: DepartmentCode;
  startDate: string;
  endDate: string;
  deadlineDate: string;
};

/**
 * 回答依頼の作成通知・催促通知の入力を組み立てる。作成と催促で本文の形式・置き換えキー・期限をそろえる。
 * 作成通知のリンクは対象期間の開始月、催促は最初の未回答日の月を指す。
 *
 * @param source - 通知の元になる依頼の内容
 * @param stage - 通知の段階
 * @param userId - 宛先ユーザー
 * @param firstUnansweredDate - 催促で最初の未回答日（YYYY-MM-DD）。作成通知では渡さない
 */
export function buildAvailabilityRequestNotification(
  source: AvailabilityRequestNotificationSource,
  stage: AvailabilityRequestNotificationStage,
  userId: string,
  firstUnansweredDate?: string,
): NotificationInput {
  const linkDate =
    stage === 'created' ? source.startDate : (firstUnansweredDate ?? source.startDate);
  const title = {
    created: 'シフト希望の回答依頼が届きました',
    d3: 'シフト希望の回答をお願いします',
    d1: 'シフト希望の締切は明日です',
  }[stage];
  return {
    userId,
    title,
    body: [
      `部門: ${DEPARTMENT_LABELS[source.departmentCode]}`,
      `対象期間: ${formatDisplayDate(source.startDate)}〜${formatDisplayDate(source.endDate)}`,
      `締切: ${formatDisplayDate(source.deadlineDate)}`,
    ].join('\n'),
    actionUrl: `/availabilities?month=${linkDate.slice(0, 7)}`,
    eventKey: availabilityRequestEventKey(source.requestId, stage),
    type: stage === 'created' ? 'availability-request-created' : 'availability-request-reminder',
    replaceKey: availabilityRequestReplaceKey(source.departmentCode),
    expiresAt: availabilityRequestNotificationExpiresAt(source.deadlineDate),
  };
}
