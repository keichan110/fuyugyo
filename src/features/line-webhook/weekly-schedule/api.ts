/**
 * 週末からの勤務予定の LINE 配信（サーバー専用）。
 */

import { captureException } from '@sentry/cloudflare';
import { and, eq, isNotNull } from 'drizzle-orm';

import { roleSchema } from '@/features/auth/schema';
import { loadPublishedSchedule, type PublishedShift } from '@/features/shifts/api';
import { addDays } from '@/lib/date';
import { scheduleToday } from '@/lib/schedule-date-range';
import type { Database } from '@/server/db/client';
import { users } from '@/server/db/schema';
import type { LineMessage } from '@/server/line/message';
import { fetchLineRemainingQuota, sendLinePush } from '@/server/line/push';

import { formatScheduleDate } from '../schedule-guide';
import { renderScheduleMessage } from '../schedule-message';
import { loadScheduleWeather } from '../schedule-weather/api';

/** 開始日を含めて表示する日数 */
const PERIOD_DAYS = 7;

const INTRO_MESSAGE: LineMessage = {
  type: 'text',
  text: '【週末からの勤務予定】\nあなたの勤務予定があるため、お知らせします。',
};

/** 配信先と、期間内の本人の勤務日 */
type Recipient = {
  userId: string;
  lineUserId: string;
  instructorId: string;
  /** 重複のない勤務日（YYYY-MM-DD）の昇順 */
  workingDates: string[];
};

/** 期間内に勤務があるインストラクターに紐付いた、有効で既知のロールを持つユーザーを選ぶ。 */
async function loadRecipients(db: Database, shifts: PublishedShift[]): Promise<Recipient[]> {
  const datesByInstructorId = new Map<string, Set<string>>();
  for (const shift of shifts) {
    for (const { id } of shift.assignedInstructors) {
      const dates = datesByInstructorId.get(id) ?? new Set<string>();
      datesByInstructorId.set(id, dates.add(shift.date));
    }
  }
  if (datesByInstructorId.size === 0) return [];

  // インストラクター数が D1 のバインド上限を超え得るため、ID ではなく有効な紐付け済みで絞る
  const rows = await db
    .select({
      userId: users.id,
      lineUserId: users.lineUserId,
      role: users.role,
      instructorId: users.instructorId,
    })
    .from(users)
    .where(and(eq(users.isActive, true), isNotNull(users.instructorId)));

  return rows.flatMap(({ userId, lineUserId, role, instructorId }) => {
    if (instructorId === null || !lineUserId || !roleSchema.safeParse(role).success) return [];
    const dates = datesByInstructorId.get(instructorId);
    if (!dates) return [];
    return [{ userId, lineUserId, instructorId, workingDates: [...dates].sort() }];
  });
}

/**
 * 週の開始日とユーザー ID から、再実行でも変わらない UUID（バージョン8）を作る。
 * LINE は同じ再送キーの配信を24時間受け付けないため、重複配信を防げる。
 */
async function buildRetryKey(startDate: string, userId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`weekly-line-schedule:${startDate}:${userId}`),
  );
  const hex = Array.from(new Uint8Array(digest).slice(0, 16), (byte, index) => {
    // UUID のバージョンとバリアントの位置を書き換える
    let value = byte;
    if (index === 6) value = (byte & 0x0f) | 0x80;
    if (index === 8) value = (byte & 0x3f) | 0x80;
    return value.toString(16).padStart(2, '0');
  }).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 配信の失敗を、固定の理由と件数だけで通知する。利用者の識別子は含めない。 */
function captureDeliveryFailure(
  failureKind: 'not_configured' | 'quota_unavailable' | 'quota_insufficient' | 'push_failed',
  counts: Record<string, number>,
): void {
  console.error('[weekly-line-schedule] delivery failed', { kind: failureKind, ...counts });
  captureException(new Error(`Operation failed: line.weekly-schedule (${failureKind})`), {
    tags: { endpoint: 'line.weekly-schedule', failureKind },
    extra: counts,
  });
}

/**
 * 予定時刻の翌日から7日間の公開済み勤務を、期間内に勤務がある本人へ LINE で知らせる。
 * 配信枠を確認できない、または対象人数に足りない場合は、誰にも送らない。
 * 個別の送信に失敗しても残りへ送り、再送はしない。
 *
 * @param db - Drizzle の DB クライアント
 * @param scheduledTime - 予定時刻。期間と再送キーを決める
 * @param config - Messaging API のチャネルアクセストークンと `LINE_LIFF_URL` の値
 * @returns 全員への配信が受け付けられたか対象がなければ true、それ以外は false
 */
export async function runWeeklyLineSchedule(
  db: Database,
  scheduledTime: Date,
  { accessToken, liffUrl }: { accessToken: string | undefined; liffUrl: string | undefined },
): Promise<boolean> {
  // 案内に示す時点は、予定時刻ではなく実際の実行時刻にする
  const generatedAt = new Date();
  const startDate = addDays(scheduleToday(scheduledTime), 1);
  const dates: [string, ...string[]] = [
    startDate,
    ...Array.from({ length: PERIOD_DAYS - 1 }, (_, index) => addDays(startDate, index + 1)),
  ];
  const shifts = await loadPublishedSchedule(db, startDate, addDays(startDate, PERIOD_DAYS - 1));
  const recipients = await loadRecipients(db, shifts);
  if (recipients.length === 0) return true;

  const targetCount = recipients.length;
  if (!accessToken) {
    captureDeliveryFailure('not_configured', { targetCount });
    return false;
  }
  const remaining = await fetchLineRemainingQuota(accessToken);
  if (remaining === null) {
    captureDeliveryFailure('quota_unavailable', { targetCount });
    return false;
  }
  // 一部の人にだけ届かないよう、全員分の枠がなければ配信しない
  if (remaining < targetCount) {
    captureDeliveryFailure('quota_insufficient', { targetCount, remaining });
    return false;
  }

  const weather = await loadScheduleWeather(db, { replyType: 'team-schedule', dates });
  let failedCount = 0;
  const failureReasons: Record<string, number> = {};
  // 外部 API への同時接続を増やさないよう、順に送る
  for (const { userId, lineUserId, instructorId, workingDates } of recipients) {
    const workingDays = workingDates.map(formatScheduleDate).join('・');
    const reply = renderScheduleMessage({
      label: '週末からの勤務予定',
      dates,
      shifts,
      instructorId,
      weather,
      guide: {
        generatedAt,
        liffUrl,
        date: startDate,
        altText: `週末からの勤務予定：あなたの勤務は${workingDays}`,
      },
    });
    const result = await sendLinePush(accessToken, {
      to: lineUserId,
      messages: [INTRO_MESSAGE, ...reply],
      retryKey: await buildRetryKey(startDate, userId),
    });
    if (!result.ok) {
      failedCount++;
      failureReasons[result.reason] = (failureReasons[result.reason] ?? 0) + 1;
    }
  }

  if (failedCount === 0) return true;
  captureDeliveryFailure('push_failed', { targetCount, failedCount, ...failureReasons });
  return false;
}
